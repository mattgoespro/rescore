import type { NetworkAccess, PairedDevice } from "./wire.js";

export type { NetworkAccess, PairedDevice };

export interface DeviceList {
  devices: PairedDevice[];
  network: NetworkAccess;
}

export interface PairingResult {
  device: PairedDevice;
  /** Shown once; the catalogue keeps only its hash. */
  key: string;
  network: NetworkAccess;
}

/**
 * What the Android app's pairing scan reads: the address to call and the key
 * to call it with.
 */
export function pairingUri(url: string, key: string): string {
  const query = new URLSearchParams({ url, key });
  return `rescore://pair?${query.toString()}`;
}
