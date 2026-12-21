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
