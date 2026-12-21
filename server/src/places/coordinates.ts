import { DomainError } from '../errors.js';

export type InputCoordinateSystem = 'WGS84' | 'GCJ-02';
export interface Coordinate {
  latitude: number;
  longitude: number;
}

const PI = Math.PI;
const A = 6378245.0;
const EE = 0.00669342162296594323;

function transformLatitude(x: number, y: number): number {
  let result = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  result += ((20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2) / 3;
  result += ((20 * Math.sin(y * PI) + 40 * Math.sin((y / 3) * PI)) * 2) / 3;
  result += ((160 * Math.sin((y / 12) * PI) + 320 * Math.sin((y * PI) / 30)) * 2) / 3;
  return result;
}

function transformLongitude(x: number, y: number): number {
  let result = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  result += ((20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2) / 3;
  result += ((20 * Math.sin(x * PI) + 40 * Math.sin((x / 3) * PI)) * 2) / 3;
  result += ((150 * Math.sin((x / 12) * PI) + 300 * Math.sin((x / 30) * PI)) * 2) / 3;
  return result;
}

export function outsideChina({ latitude, longitude }: Coordinate): boolean {
  return longitude < 72.004 || longitude > 137.8347 || latitude < 0.8293 || latitude > 55.8271;
}

export function wgs84ToGcj02(point: Coordinate): Coordinate {
  if (outsideChina(point)) return { ...point };
  const dLat = transformLatitude(point.longitude - 105, point.latitude - 35);
  const dLon = transformLongitude(point.longitude - 105, point.latitude - 35);
  const radLat = (point.latitude / 180) * PI;
  let magic = Math.sin(radLat);
  magic = 1 - EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  const latitude = (dLat * 180) / (((A * (1 - EE)) / (magic * sqrtMagic)) * PI);
  const longitude = (dLon * 180) / ((A / sqrtMagic) * Math.cos(radLat) * PI);
  return { latitude: point.latitude + latitude, longitude: point.longitude + longitude };
}

export function gcj02ToWgs84(point: Coordinate): Coordinate {
  if (outsideChina(point)) return { ...point };
  const transformed = wgs84ToGcj02(point);
  return {
    latitude: point.latitude * 2 - transformed.latitude,
    longitude: point.longitude * 2 - transformed.longitude,
  };
}

export function normalizeToWgs84(
  point: Coordinate,
  coordinateSystem: InputCoordinateSystem,
): Coordinate {
  if (
    !Number.isFinite(point.latitude) ||
    !Number.isFinite(point.longitude) ||
    point.latitude < -90 ||
    point.latitude > 90 ||
    point.longitude < -180 ||
    point.longitude > 180
  ) {
    throw new DomainError('INVALID_REQUEST', '经纬度超出有效范围', 400);
  }
  return coordinateSystem === 'GCJ-02' ? gcj02ToWgs84(point) : { ...point };
}
