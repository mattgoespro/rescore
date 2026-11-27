/** A device allowed to call this PC's catalogue over the network. */
export interface PairedDevice {
  id: string;
  name: string;
  createdAt: string;
}

/** The catalogue's listener for paired devices. */
export interface NetworkAccess {
  /** 0 when network access is turned off. */
  port: number;
  listening: boolean;
  /** Addresses on this PC's networks, such as http://192.168.1.20:3848. */
  urls: string[];
}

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
