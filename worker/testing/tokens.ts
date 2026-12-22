/** Test identity provider: an RSA key pair, its JWKS, and signed ID tokens. */
import { base64UrlEncode } from "../encoding";

const encoder = new TextEncoder();

export interface TestProvider {
  readonly kid: string;
  readonly jwks: { keys: JsonWebKey[] };
  sign(claims: Record<string, unknown>, header?: Record<string, unknown>): Promise<string>;
}

export async function createTestProvider(kid = "test-key"): Promise<TestProvider> {
  const algorithm = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };
  const pair = (await crypto.subtle.generateKey(algorithm, true, ["sign", "verify"]));
  const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return {
    kid,
    jwks: { keys: [{ kty: "RSA", n: publicJwk.n, e: publicJwk.e, alg: "RS256", use: "sig", kid } as JsonWebKey] },
    async sign(claims, header = {}) {
      const head = base64UrlEncode(encoder.encode(JSON.stringify({ alg: "RS256", typ: "JWT", kid, ...header })));
      const body = base64UrlEncode(encoder.encode(JSON.stringify(claims)));
      const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, encoder.encode(`${head}.${body}`));
      return `${head}.${body}.${base64UrlEncode(new Uint8Array(signature))}`;
    },
  };
}
