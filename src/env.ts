export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  PUBLIC_ORIGIN?: string;
  NORM_BASE_URL?: string;
  ATTEST_COMMIT?: string;
  ATTEST_SOURCE_SHA256?: string;
  ATTEST_ASSETS_SHA256?: string;
  ATTEST_BUILT_AT?: string;
  ATTEST_RUN_URL?: string;
}

export const SERVICE_NAME = 'thinker';
export const SERVICE_VERSION = '0.1.0';
export const DEFAULT_NORM_BASE_URL = 'https://norm.ntnl.io';
export const MAX_JSON_BODY_BYTES = 512 * 1024;
