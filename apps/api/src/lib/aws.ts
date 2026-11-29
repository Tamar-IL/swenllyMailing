/**
 * apps/api/src/lib/aws.ts — the few AWS facts that both `config.ts` (validation) and the SES
 * adapter (trust decisions) must agree on. Kept out of `adapters/` so config does not import an
 * adapter; there is exactly one definition of "a real SES region" and "the SNS host for it".
 */

/** SES regions this build accepts. A region outside the list is a config error, not a guess. */
export const SES_REGIONS: readonly string[] = [
  'us-east-1', 'us-east-2', 'us-west-1', 'us-west-2', 'af-south-1', 'ap-south-1', 'ap-south-2',
  'ap-northeast-1', 'ap-northeast-2', 'ap-northeast-3', 'ap-southeast-1', 'ap-southeast-2',
  'ap-southeast-3', 'ap-southeast-5', 'ca-central-1', 'ca-west-1', 'eu-central-1', 'eu-central-2',
  'eu-west-1', 'eu-west-2', 'eu-west-3', 'eu-north-1', 'eu-south-1', 'il-central-1', 'me-south-1',
  'me-central-1', 'sa-east-1',
];

/** `arn:aws:sns:<region>:<12-digit account>:<topic name>` — the only partition we accept is `aws`. */
export function parseSnsTopicArn(arn: string): { region: string; accountId: string; name: string } | null {
  const m = /^arn:aws:sns:([a-z0-9-]+):(\d{12}):([A-Za-z0-9_-]{1,256})$/.exec(arn);
  return m ? { region: m[1]!, accountId: m[2]!, name: m[3]! } : null;
}

/** The one host SNS certificates and confirmation URLs may come from, for a region. */
export const snsHost = (region: string): string => `sns.${region}.amazonaws.com`;

/**
 * The one SES API endpoint for a region (R21-3 / AS-03). Passed to the SDK EXPLICITLY: the SDK
 * otherwise reads `AWS_ENDPOINT_URL` / `AWS_ENDPOINT_URL_SESV2` and the shared config file's
 * `endpoint_url`, which would send raw MIME and the SigV4 header to a host the environment chose.
 */
export const sesEndpoint = (region: string): string => `https://email.${region}.amazonaws.com`;
