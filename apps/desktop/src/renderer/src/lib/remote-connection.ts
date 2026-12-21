import {
  remoteApiAddress,
  type RemoteCredentials,
} from "../../../shared/settings";

export type RemoteCredential = "password" | "key";

type ResolveOptions = {
  readonly address: string;
  readonly credential: RemoteCredential;
  readonly secret: string;
  readonly saved: RemoteCredentials;
  readonly signIn: (
    address: string,
    password: string,
  ) => Promise<RemoteCredentials>;
};

export function hasSavedKeyFor(
  address: string,
  saved: RemoteCredentials,
): boolean {
  const url = remoteApiAddress(address);
  return (
    url !== null &&
    saved.remoteApiKey !== "" &&
    url === remoteApiAddress(saved.remoteApiUrl)
  );
}

/**
 * The connection the form describes, signing in when it holds a password.
 * Throws what to correct. A blank secret keeps the key saved for the address.
 */
export async function resolveRemoteConnection({
  address,
  credential,
  secret,
  saved,
  signIn,
}: ResolveOptions): Promise<RemoteCredentials> {
  const url = remoteApiAddress(address);
  if (url === null) {
    throw new Error("Enter the server's address, such as rescore.example.com.");
  }
  if (!secret.trim()) {
    if (hasSavedKeyFor(address, saved)) {
      return { remoteApiUrl: url, remoteApiKey: saved.remoteApiKey };
    }
    throw new Error(
      credential === "password"
        ? "Enter the server's password."
        : "Enter the device key.",
    );
  }
  return credential === "password"
    ? signIn(url, secret)
    : { remoteApiUrl: url, remoteApiKey: secret.trim() };
}
