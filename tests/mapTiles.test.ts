import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import L from 'leaflet';
import * as tiles from '@/utils/mapTiles';

const vector = vi.hoisted(() => ({ create: vi.fn(), setWorkerUrl: vi.fn(), get: vi.fn() }));
vi.mock('maplibre-gl', () => ({ setWorkerUrl: vector.setWorkerUrl }));
vi.mock('@maplibre/maplibre-gl-leaflet', () => ({ maplibreGL: vector.create }));
vi.mock('@/utils/api', () => ({ default: { get: vector.get } }));

beforeEach(() => {
  vector.get.mockReset().mockResolvedValue({
    success: true,
    data: { map_style_dark_url: '', map_style_light_url: '' },
  });
  vector.create.mockReset();
});

afterEach(() => {
  document.documentElement.classList.remove('dark');
  vi.restoreAllMocks();
});

describe('keyless basemap lifecycle', () => {
  it('registers a bundled worker URL instead of a missing relative worker', () => {
    expect(vector.setWorkerUrl).toHaveBeenCalledWith(expect.stringContaining('maplibre-gl-worker'));
  });
  it('exports the shared lifecycle', () => {
    expect(tiles).toHaveProperty('createMapBaseLayer');
  });
  it('uses OSM in light mode, swaps only the base on theme changes, and disposes', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const map = L.map(host).setView([51, -1], 9);
    const marker = L.marker([51, -1]).addTo(map);
    const layer = L.layerGroup();
    const gl = { on: vi.fn(), off: vi.fn() };
    vector.create.mockReturnValue(Object.assign(layer, { getMaplibreMap: () => gl }));
    const raster = vi.spyOn(L, 'tileLayer');
    const controller = tiles.createMapBaseLayer(map);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(raster).toHaveBeenCalledWith(
      'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      expect.objectContaining({ maxZoom: 19 }),
    );
    document.documentElement.classList.add('dark');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(vector.create).toHaveBeenCalledWith(
      expect.objectContaining({ style: 'https://tiles.openfreemap.org/styles/dark' }),
    );
    expect(map.hasLayer(marker)).toBe(true);
    expect(map.getZoom()).toBe(9);
    expect(map.getCenter()).toEqual(L.latLng(51, -1));
    expect(
      host.querySelector('.leaflet-control-attribution a[href="https://openfreemap.org/"]'),
    ).not.toBeNull();
    controller.dispose();
    expect(map.hasLayer(layer)).toBe(false);
    map.remove();
    host.remove();
  });
  it('falls back after vector creation failure when no server is configured', async () => {
    document.documentElement.classList.add('dark');
    vector.create.mockImplementation(() => {
      throw new Error('WebGL unavailable');
    });
    const host = document.createElement('div');
    const map = L.map(host).setView([1, 2], 3);
    const raster = vi.spyOn(L, 'tileLayer');
    const controller = tiles.createMapBaseLayer(map);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(raster).toHaveBeenCalled();
    controller.dispose();
    map.remove();
  });
  it('falls back on style errors and ignores stale errors after disposal', async () => {
    document.documentElement.classList.add('dark');
    let error!: () => void;
    const layer = L.layerGroup();
    const gl = {
      on: vi.fn((event: string, fn: () => void) => {
        if (event === 'error') error = fn;
      }),
      off: vi.fn(),
    };
    vector.create.mockReturnValue(Object.assign(layer, { getMaplibreMap: () => gl }));
    const host = document.createElement('div');
    const map = L.map(host).setView([1, 2], 3);
    const raster = vi.spyOn(L, 'tileLayer');
    const controller = tiles.createMapBaseLayer(map);
    await new Promise((resolve) => setTimeout(resolve, 0));
    error();
    expect(map.hasLayer(layer)).toBe(false);
    expect(raster).toHaveBeenCalledTimes(1);
    controller.dispose();
    error();
    expect(raster).toHaveBeenCalledTimes(1);
    expect(gl.off).toHaveBeenCalled();
    map.remove();
  });
  it('uses the configured server for both themes without removing overlays', async () => {
    vector.get.mockResolvedValue({
      success: true,
      data: {
        map_style_dark_url: 'https://maps.example.test:8443/styles/custom-dark/style.json?key=dark',
        map_style_light_url:
          'https://maps.example.test:8443/styles/custom-light/style.json?key=light',
      },
    });
    const host = document.createElement('div');
    const map = L.map(host).setView([1, 2], 3);
    const marker = L.marker([1, 2]).addTo(map);
    const gl = { on: vi.fn(), off: vi.fn() };
    vector.create.mockImplementation(() =>
      Object.assign(L.layerGroup(), {
        getMaplibreMap: () => gl,
      }),
    );
    const raster = vi.spyOn(L, 'tileLayer');
    const controller = tiles.createMapBaseLayer(map);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(vector.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        style: 'https://maps.example.test:8443/styles/custom-light/style.json?key=light',
      }),
    );
    document.documentElement.classList.add('dark');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(vector.create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        style: 'https://maps.example.test:8443/styles/custom-dark/style.json?key=dark',
      }),
    );
    expect(raster).not.toHaveBeenCalled();
    expect(map.hasLayer(marker)).toBe(true);
    controller.dispose();
    map.remove();
  });
  it('shows an error without requesting public tiles when the configured map fails', async () => {
    vector.get.mockResolvedValue({
      success: true,
      data: {
        map_style_dark_url: 'https://maps.example.test/styles/dark/style.json',
        map_style_light_url: 'https://maps.example.test/styles/light/style.json',
      },
    });
    vector.create.mockImplementation(() => {
      throw new Error('unavailable');
    });
    const host = document.createElement('div');
    const map = L.map(host).setView([1, 2], 3);
    const raster = vi.spyOn(L, 'tileLayer');
    const controller = tiles.createMapBaseLayer(map);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(raster).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Map');
    controller.dispose();
    map.remove();
  });
  it('shows an error when the configured style fails after loading starts', async () => {
    vector.get.mockResolvedValue({
      success: true,
      data: {
        map_style_dark_url: 'https://maps.example.test/styles/dark/style.json',
        map_style_light_url: 'https://maps.example.test/styles/light/style.json',
      },
    });
    let styleError!: (error: unknown) => void;
    const layer = L.layerGroup();
    const gl = {
      on: vi.fn((event: string, handler: (error: unknown) => void) => {
        if (event === 'error') styleError = handler;
      }),
      off: vi.fn(),
    };
    vector.create.mockReturnValue(Object.assign(layer, { getMaplibreMap: () => gl }));
    const host = document.createElement('div');
    const map = L.map(host).setView([1, 2], 3);
    const raster = vi.spyOn(L, 'tileLayer');
    const controller = tiles.createMapBaseLayer(map);
    await new Promise((resolve) => setTimeout(resolve, 0));
    styleError(new Error('style failed'));
    expect(map.hasLayer(layer)).toBe(false);
    expect(raster).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    controller.dispose();
    map.remove();
  });
  it('uses the configured tile source attribution and removes it on disposal', async () => {
    vector.get.mockResolvedValue({
      success: true,
      data: {
        map_style_dark_url: 'https://maps.example.test/styles/dark/style.json',
        map_style_light_url: 'https://maps.example.test/styles/light/style.json',
      },
    });
    let loaded!: () => void;
    const gl = {
      on: vi.fn((event: string, handler: () => void) => {
        if (event === 'load') loaded = handler;
      }),
      off: vi.fn(),
      getStyle: () => ({ sources: { tiles: {} } }),
      getSource: () => ({ attribution: '<a href="https://credits.example.test/" onclick="alert(1)">Tile credits</a><img src=x onerror="alert(1)"><script>alert(1)</script><a href="javascript:alert(1)">bad link</a>' }),
    };
    vector.create.mockReturnValue(Object.assign(L.layerGroup(), { getMaplibreMap: () => gl }));
    const host = document.createElement('div');
    const map = L.map(host).setView([1, 2], 3);
    const controller = tiles.createMapBaseLayer(map);
    await new Promise((resolve) => setTimeout(resolve, 0));
    loaded();
    expect(host.querySelector('.leaflet-control-attribution')?.textContent).toContain('Tile credits');
    expect(host.querySelector('.leaflet-control-attribution a[href="https://credits.example.test/"]')).not.toBeNull();
    expect(host.querySelector('.leaflet-control-attribution [onclick], .leaflet-control-attribution img, .leaflet-control-attribution script, .leaflet-control-attribution a[href^="javascript:"]')).toBeNull();
    controller.dispose();
    expect(host.querySelector('.leaflet-control-attribution')?.textContent).not.toContain('Tile credits');
    map.remove();
  });
  it('shows an error rather than public tiles if map configuration cannot be read', async () => {
    vector.get.mockRejectedValue(new Error('configuration unavailable'));
    const host = document.createElement('div');
    const map = L.map(host).setView([1, 2], 3);
    const raster = vi.spyOn(L, 'tileLayer');
    const controller = tiles.createMapBaseLayer(map);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(raster).not.toHaveBeenCalled();
    expect(vector.create).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    controller.dispose();
    map.remove();
  });
  it.each([
    ['missing light URL', { map_style_dark_url: 'https://maps.example.test/dark.json' }],
    [
      'empty light URL',
      { map_style_dark_url: 'https://maps.example.test/dark.json', map_style_light_url: '' },
    ],
    [
      'whitespace light URL',
      { map_style_dark_url: 'https://maps.example.test/dark.json', map_style_light_url: '   ' },
    ],
    [
      'invalid light URL',
      {
        map_style_dark_url: 'https://maps.example.test/dark.json',
        map_style_light_url: 'not a URL',
      },
    ],
    [
      'unsupported protocol',
      {
        map_style_dark_url: 'https://maps.example.test/dark.json',
        map_style_light_url: 'file:///map-style.json',
      },
    ],
  ])('shows an error and does not request public tiles for a %s', async (_description, data) => {
    vector.get.mockResolvedValue({ success: true, data });
    const host = document.createElement('div');
    const map = L.map(host).setView([1, 2], 3);
    const raster = vi.spyOn(L, 'tileLayer');
    const controller = tiles.createMapBaseLayer(map);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(raster).not.toHaveBeenCalled();
    expect(vector.create).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    controller.dispose();
    map.remove();
  });
  it('does not initialize a map after its configuration request is disposed', async () => {
    let resolve!: (value: unknown) => void;
    vector.get.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const host = document.createElement('div');
    const map = L.map(host).setView([1, 2], 3);
    const controller = tiles.createMapBaseLayer(map);
    controller.dispose();
    resolve({
      success: true,
      data: {
        map_style_dark_url: 'https://maps.example.test/styles/dark/style.json',
        map_style_light_url: 'https://maps.example.test/styles/light/style.json',
      },
    });
    await new Promise((done) => setTimeout(done, 0));
    expect(vector.create).not.toHaveBeenCalled();
    map.remove();
  });
});
