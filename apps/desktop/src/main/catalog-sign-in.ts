import { signInResponse } from "@rescore/core/wire";
import {
  isLocalNetworkHost,
  remoteApiAddress,
  type RemoteCredentials,
} from "../shared/settings";

const DEVICE_NAME_MAX = 60;
const TIMEOUT_MS = 10_000;

type SignInOptions = {
  readonly address: string;
  readonly password: string;
  readonly deviceName: string;
  readonly send?: typeof fetch;
};

function reasonFrom(body: unknown): string | null {
  if (typeof body !== "object" || body === null || !("error" in body)) {
    return null;
  }
  return typeof body.error === "string" ? body.error : null;
}

/**
 * Trades a remote catalogue's password for a key of this PC's own. Only the
 * key is kept. Each request issues a key, so a failed one is not repeated.
 */
export async function signInToCatalog({
  address,
  password,
  deviceName,
  send = fetch,
}: SignInOptions): Promise<RemoteCredentials> {
  const url = remoteApiAddress(address);
  if (url === null) {
    throw new Error("Enter the server's address, such as rescore.example.com.");
  }
  const { protocol, hostname } = new URL(url);
  if (protocol === "http:" && !isLocalNetworkHost(hostname)) {
    throw new Error(
      "This address uses plain HTTP outside your local network, so the password would travel readable. Use https://.",
    );
  }
  let response: Response;
  try {
    response = await send(`${url}/v1/sign-in`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        password,
        name: deviceName.slice(0, DEVICE_NAME_MAX),
      }),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new Error(`Cannot reach ${url}.`, { cause: error });
  }
  const body: unknown = await response.json().catch(() => null);

  // An API from before password sign-in refuses every request without a key.
  if (response.status === 401) {
    throw new Error(
      "This server does not take a password yet. Update its API, or use a device key.",
    );
  }
  if (!response.ok) {
    throw new Error(
      reasonFrom(body) ?? `Cannot sign in at ${url} (${response.status}).`,
    );
  }
  const signedIn = signInResponse.safeParse(body);
  if (!signedIn.success) {
    throw new Error(`${url} is not a Rescore API.`);
  }
  return { remoteApiUrl: url, remoteApiKey: signedIn.data.key };
}
