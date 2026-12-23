import L from 'leaflet';
import { maplibreGL } from '@maplibre/maplibre-gl-leaflet';
import { setWorkerUrl } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import 'maplibre-gl/dist/maplibre-gl.css';
import ApiService from '@/utils/api';
import { i18n } from '@/i18n';
import { escapeHtml } from '@/utils/escapeHtml';

// MapLibre's ESM worker must be emitted and addressed by Vite, not resolved
// relative to the combined application chunk on the repeater.
setWorkerUrl(workerUrl);

const OSM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
const VECTOR_ATTRIBUTION =
  '<a href="https://openfreemap.org/">OpenFreeMap</a> · <a href="https://www.openmaptiles.org/">OpenMapTiles</a> · ' +
  OSM_ATTRIBUTION;
const LOCAL_VECTOR_ATTRIBUTION =
  '<a href="https://www.openmaptiles.org/">OpenMapTiles</a> · ' + OSM_ATTRIBUTION;

type MapStyleConfig = {
  map_style_dark_url: string;
  map_style_light_url: string;
};

function safeAttribution(html: string): string {
  const body = new DOMParser().parseFromString(html, 'text/html').body;
  const render = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return escapeHtml(node.textContent);
    if (!(node instanceof Element) || ['SCRIPT', 'STYLE'].includes(node.tagName)) return '';
    const text = Array.from(node.childNodes, render).join('');
    const href = node.getAttribute('href');
    return node.tagName === 'A' && href && /^https?:\/\//i.test(href)
      ? `<a href="${escapeHtml(href)}">${text}</a>`
      : text;
  };
  return Array.from(body.childNodes, render).join('');
}

function validateStyleUrl(value: string): string {
  const url = new URL(value);
  if (
    !/^https?:\/\//i.test(value) ||
    !['http:', 'https:'].includes(url.protocol) ||
    !url.host ||
    url.username ||
    url.password
  ) {
    throw new Error('Invalid map style URL');
  }
  return value;
}

/** Owns only the base layer; overlays, viewport and Leaflet input remain untouched. */
export function createMapBaseLayer(map: L.Map) {
  let layer: L.Layer | null = null;
  let errorControl: L.Control | null = null;
  let detach = () => {};
  let disposed = false;
  let generation = 0;
  let dark: boolean | undefined;
  let attribution = '';
  let styles: { dark: string; light: string } | null | undefined;
  const control = map.attributionControl ?? L.control.attribution().addTo(map);
  const setAttribution = (value: string) => {
    if (value === attribution) return;
    if (attribution) control.removeAttribution(attribution);
    attribution = value;
    if (value) control.addAttribution(value);
  };
  const clear = () => {
    detach();
    detach = () => {};
    errorControl?.remove();
    errorControl = null;
    if (layer) {
      const previous = layer;
      layer = null;
      // A WebGL constructor can fail part-way through Leaflet's onAdd.
      try {
        map.removeLayer(previous);
      } catch {
        previous.getPane()?.querySelector('.leaflet-gl-layer')?.remove();
      }
    }
    setAttribution('');
  };
  const showError = (error: unknown) => {
    console.error('Unable to load map:', error);
    const message = new L.Control({ position: 'topright' });
    message.onAdd = () => {
      const element = L.DomUtil.create('div', 'leaflet-bar bg-surface text-content-primary px-3 py-2');
      element.setAttribute('role', 'alert');
      element.textContent = i18n.global.t('map.basemapUnavailable');
      return element;
    };
    message.addTo(map);
    errorControl = message;
  };
  const raster = () => {
    layer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 });
    layer.addTo(map);
    setAttribution(OSM_ATTRIBUTION);
  };
  const update = () => {
    const nextDark = document.documentElement.classList.contains('dark');
    if (disposed || styles === undefined || nextDark === dark) return;
    dark = nextDark;
    const current = ++generation;
    clear();
    if (!styles && !dark) {
      raster();
      return;
    }
    const fallback = (error: unknown) => {
      if (disposed || current !== generation) return;
      ++generation;
      clear();
      if (styles) showError(error);
      else raster();
    };
    try {
      const vector = maplibreGL({
        style: styles
          ? dark
            ? styles.dark
            : styles.light
          : 'https://tiles.openfreemap.org/styles/dark',
        attributionControl: false,
      });
      layer = vector;
      vector.addTo(map);
      const gl = vector.getMaplibreMap();
      const updateAttribution = () => {
        const sources = gl.getStyle()?.sources ?? {};
        const credits = Object.keys(sources)
          .map((id) => gl.getSource(id)?.attribution)
          .filter((value): value is string => typeof value === 'string' && value.length > 0)
          .map(safeAttribution);
        setAttribution(credits.join(' · ') || LOCAL_VECTOR_ATTRIBUTION);
      };
      gl.on('error', fallback);
      gl.on('webglcontextlost', fallback);
      if (styles) gl.on('load', updateAttribution);
      detach = () => {
        gl.off('error', fallback);
        gl.off('webglcontextlost', fallback);
        if (styles) gl.off('load', updateAttribution);
      };
      setAttribution(styles ? LOCAL_VECTOR_ATTRIBUTION : VECTOR_ATTRIBUTION);
    } catch (error) {
      fallback(error);
    }
  };
  const observer = new MutationObserver(update);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  void ApiService.get<MapStyleConfig>('/map_config')
    .then((response) => {
      if (disposed) return;
      const darkUrl = response.data?.map_style_dark_url;
      const lightUrl = response.data?.map_style_light_url;
      if (
        !response.success ||
        typeof darkUrl !== 'string' ||
        typeof lightUrl !== 'string'
      ) {
        throw new Error(response.error || 'Invalid map configuration response');
      }
      const dark = darkUrl.trim();
      const light = lightUrl.trim();
      if (darkUrl === '' && lightUrl === '') {
        styles = null;
      } else {
        if (!dark || !light) throw new Error('Both map style URLs must be configured');
        styles = {
          dark: validateStyleUrl(dark),
          light: validateStyleUrl(light),
        };
      }
      update();
    })
    .catch((error: unknown) => {
      if (!disposed) showError(error);
    });
  return {
    dispose() {
      disposed = true;
      ++generation;
      observer.disconnect();
      clear();
    },
  };
}
