import type { InputCoordinateSystem } from './coordinates.js';

export interface Place {
  id: string;
  tripId: string;
  source: 'tencent' | 'manual';
  sourcePlaceId: string | null;
  name: string;
  address: string | null;
  city: string | null;
  province: string | null;
  coordinateSystem: 'WGS84';
  latitude: number;
  longitude: number;
  createdAt: string;
}

export interface PlaceCandidate {
  source: 'tencent';
  sourcePlaceId: string;
  name: string;
  address: string | null;
  city: string | null;
  province: string | null;
  coordinateSystem: 'GCJ-02';
  latitude: number;
  longitude: number;
}

export interface CreatePlaceInput {
  tripId: string;
  source: 'tencent' | 'manual';
  sourcePlaceId?: string;
  name: string;
  address?: string;
  city?: string;
  province?: string;
  coordinateSystem: InputCoordinateSystem;
  latitude: number;
  longitude: number;
}

export interface PersistPlaceInput extends Omit<CreatePlaceInput, 'coordinateSystem'> {
  coordinateSystem: 'WGS84';
  sourceCoordinateSystem: InputCoordinateSystem;
  sourceLatitude: number;
  sourceLongitude: number;
}

export interface PlaceSearchInput {
  keyword: string;
  city?: string;
  pageIndex: number;
  pageSize: number;
}

export interface PlaceSearchResult {
  data: PlaceCandidate[];
  hasMore: boolean;
  nextPageIndex: number | null;
}

export interface PlaceSearchProvider {
  search(input: PlaceSearchInput): Promise<PlaceSearchResult>;
}

export interface PlaceRepository {
  assertTripMember(userId: string, tripId: string): Promise<void>;
  createPlace(userId: string, input: PersistPlaceInput): Promise<Place>;
}
