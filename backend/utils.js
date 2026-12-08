import url from "url";
import crypto from "crypto";

const activeKeys = [];

const apiPath = process.env.API_PATH || '/bigbluebutton/api/';
const REDIS_HASH_KEYS_EXPIRATION_IN_SECONDS = process.env.REDIS_HASH_KEYS_EXPIRATION_IN_SECONDS || 24 * 3600;
export const REASON_CODE_NOT_ELEGIBLE_FOR_FEEDBACK = [
  'max_participants_reason',
  'system_requested_eject_reason',
  'user_requested_eject_reason',
  'banned_user_rejoining_reason',
];
export const ERROR_CODE_NOT_ELEGIBLE_FOR_FEEDBACK = [
  'checksumError',
  'invalidMeetingId',
  'meetingForciblyEnded',
  'invalidPassword',
  'mismatchCreateTime',
  'maxParticipantsReached',
  'guestDeniedAccess',
];

/**
 * queryFromUrl - Returns the query string from a URL string while preserving
 *                encoding.
 * @param {string} fullUrl - The URL to extract the query string from.
 * @returns {string} - The query string.
 * @private
 */
const queryFromUrl = (fullUrl) => {
  let query = fullUrl.replace(/&checksum=[^&]*/, '');
  query = query.replace(/checksum=[^&]*&/, '');
  query = query.replace(/checksum=[^&]*$/, '');
  const matched = query.match(/\?(.*)/);
  if (matched != null) {
    return matched[1];
  } else {
    return '';
  }
};

/**
 * methodFromUrl - Returns the API method string from a URL.
 * @param {string} fullUrl - The URL to extract the API method string from.
 * @returns {string} - The API method string.
 * @private
 */
const methodFromUrl = (fullUrl) => {
  const urlObj = url.parse(fullUrl, true);
  return urlObj.pathname.substr(apiPath.length);
};

/**
 * isChecksumAlgorithmSupported - Checks if a checksum algorithm is supported.
 * @param {string} algorithm - The algorithm to check.
 * @param {string} supported - The list of supported algorithms.
 * @returns {boolean} - Whether the algorithm is supported or not.
 * @private
 */
const isChecksumAlgorithmSupported = (algorithm, supported) => {
  if (supported == null || supported.length === 0) return false;
  return supported.indexOf(algorithm) !== -1;
};

/**
 * getChecksumAlgorithmFromLength - Returns the checksum algorithm that matches a checksum length.
 * @param {number} length - The length of the checksum.
 * @returns {string} - The checksum algorithm (one of sha1, sha256, sha384, sha512).
 * @private
 * @throws {Error} - If no algorithm could be found that matches the provided checksum length.
 */
const getChecksumAlgorithmFromLength = (length) => {
  switch (length) {
    case 40:
      return "sha1";
    case 64:
      return "sha256";
    case 96:
      return "sha384";
    case 128:
      return "sha512";
    default:
      throw new Error(`No algorithm could be found that matches the provided checksum length: ${length}`);
  }
};

/*
 * Public
 */

/**
 * ipFromRequest - Returns the IP address of the client that made a request `req`.
 *                 If can not determine the IP, returns `127.0.0.1`.
 * @param {object} req - The request object.
 * @returns {string} - The IP address of the client.
 * @public
 */
const ipFromRequest = (req) => {
  // the first ip in the list if the ip of the client
  // the others are proxys between him and us
  let ipAddress;
  if ((req.headers != null ? req.headers["x-forwarded-for"] : undefined) != null) {
    let ips = req.headers["x-forwarded-for"].split(",");
    ipAddress = ips[0] != null ? ips[0].trim() : undefined;
  }

  // fallbacks
  if (!ipAddress) { ipAddress = req.headers != null ? req.headers["x-real-ip"] : undefined; } // when behind nginx
  if (!ipAddress) { ipAddress = req.connection != null ? req.connection.remoteAddress : undefined; }
  if (!ipAddress) { ipAddress = "127.0.0.1"; }
  return ipAddress;
};

/**
 * shaHex - Calculates the SHA hash of a string.
 * @param {string} data - The string to calculate the hash for.
 * @param {string} algorithm - Hashing algorithm to use (sha1, sha256, sha384, sha512).
 * @returns {string} - The hash of the string.
 * @public
 */
const shaHex = (data, algorithm) => {
  return crypto.createHash(algorithm).update(data).digest("hex");
};

/**
 * checksumAPI - Calculates the checksum of a URL using a secret and a hashing algorithm.
 * @param {string} fullUrl - The URL to calculate the checksum for.
 * @param {string} salt - The secret to use for the checksum.
 * @param {string} algorithm - The hashing algorithm to use (sha1, sha256, sha384, sha512).
 * @returns {string} - The checksum of the URL.
 * @public
 */
const checksumAPI = (fullUrl, salt, algorithm) => {
  const query = queryFromUrl(fullUrl);
  const method = methodFromUrl(fullUrl);

  return shaHex(method + query + salt, algorithm);
};

/**
 * isUrlChecksumValid - Checks if the checksum of a URL is valid against a secret
 *                      and a hashing algorithm.
 * @param {string} urlStr - The URL to check.
 * @param {string} secret - The secret to use for the checksum.
 * @param {Array} supportedAlgorithms - The list of supported algorithms.
 * @returns {boolean} - Whether the checksum is valid or not.
 * @public
 */
const isUrlChecksumValid = (urlStr, secret, supportedAlgorithms) => {
  const urlObj = url.parse(urlStr, true);
  const checksum = urlObj.query["checksum"];
  const algorithm = getChecksumAlgorithmFromLength(checksum.length);

  if (!isChecksumAlgorithmSupported(algorithm, supportedAlgorithms)) {
    return false;
  }

  return checksum === checksumAPI(urlStr, secret, algorithm, supportedAlgorithms);
};

/**
 * isEmpty - Checks if an arbitrary value classifies as an empty array or object.
 * @param {*} obj - The value to check.
 * @returns {boolean} - Whether the value is empty or not.
 * @public
 */
const isEmpty = (obj) => [Object, Array].includes((obj || {}).constructor)
  && !Object.entries((obj || {})).length;

/**
 * sortBy - Sorts an array of objects by a key.
 * @param {string|number} key - The key to sort by.
 * @returns {Function} - A function that can be used to sort an array of objects by the given key.
 * @public
 */
const sortBy = (key) => (a, b) => {
  if (a[key] > b[key]) return 1;
  if (a[key] < b[key]) return -1;
  return 0;
};

/**
 * hSetWithExpiration - Adds an entry to the redis hash table and
 * assign an expiration time to that key
 * @param {import("redis").RedisClientType} redisClient - A connected Redis client instance.
 * @param {string} key - the key to store the value
 * @param {string} field - the field to be store
 * @param {object} options - options object
 * @param {number} options.expire_seconds - expiration time in seconds (default: 24 hours)
 * @param {boolean} options.trackActiveKeys - whether to track the active keys for cleanup (default: true)
 * @returns {Promise<void>}
 * @public
 */

const hSetWithExpiration = async (
  redisClient,
  key,
  field, {
    expire_seconds=REDIS_HASH_KEYS_EXPIRATION_IN_SECONDS,
    trackActiveKeys=true,
  } = {},
) => {
  if (trackActiveKeys) activeKeys.push(key);

  const cleanField = Object.fromEntries(
    Object.entries(field).filter(([, value]) => value !== undefined),
  );

  await redisClient.multi()
    .hSet(key, cleanField)
    .expire(key, expire_seconds)
    .exec();
}

/**
 * redisStaleKeysCleanup - Removes keys from the hash table for a given keyId.
 * @param {import("redis").RedisClientType} redisClient - A connected Redis client instance
 * @param {string} keyId - The keyId to be removed. A keyId is a unique identifier
 *                         present at the end of keys (e.g. `feedback:<key>:<keyId>`).
 */
const redisStaleKeysCleanup = async (redisClient, keyId) => {
  if (!keyId) return;

  const { keysToDelete, keysToKeep } = activeKeys.reduce((acc, key) => {
    // searches for the keys containing the keyId
    // Keys have the following format:
    // - feedback:session:<keyId>
    // - feedback:user:<keyId>
    if (key.includes(keyId)) {
      acc.keysToDelete.push(key);
    } else {
      acc.keysToKeep.push(key);
    }
    return acc;
  }, { keysToDelete: [], keysToKeep: [] });

  await Promise.all(keysToDelete.map(key => redisClient.del(key)));
  activeKeys.splice(0, activeKeys.length, ...keysToKeep);
}

const ANY_HOST = '*';

/**
 * isAllowedRedirectUrl - Whether `rawUrl` is a safe, operator-approved
 * redirect target: an absolute http(s) URL whose host is in `allowedHosts`.
 * Rejects `javascript:`/`data:`/etc. schemes and any host not explicitly
 * allowed, since `redirectUrl` can come from BBB meeting/user metadata set
 * by whoever created the meeting. A `*` entry in `allowedHosts` turns the
 * host check off; the scheme check always applies.
 * @param {string} rawUrl - The candidate redirect URL.
 * @param {Array<string>} allowedHosts - Lowercase hostnames allowed as
 * targets, or `*` for any host.
 * @returns {boolean}
 * @public
 */
const isAllowedRedirectUrl = (rawUrl, allowedHosts) => {
  if (!rawUrl) return false;

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch (e) {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;

  const hosts = allowedHosts || [];
  return hosts.includes(ANY_HOST) || hosts.includes(parsed.hostname.toLowerCase());
};

/**
 * firstAllowedRedirectUrl - The first of `candidates` that passes
 * `isAllowedRedirectUrl`, or `''`. Candidates are typically cached Redis
 * values read back out at request time (e.g. `/feedback/check`'s skip
 * branch, `/feedback/submit`), which must be revalidated on every read since
 * a record could predate the allowlist or have been written by a path that
 * skipped validation.
 * @param {Array<string>} candidates - Candidate redirect URLs, in priority order.
 * @param {Array<string>} allowedHosts - Lowercase hostnames allowed as targets.
 * @returns {string}
 * @public
 */
const firstAllowedRedirectUrl = (candidates, allowedHosts) => (
  (candidates || []).find((candidate) => isAllowedRedirectUrl(candidate, allowedHosts)) || ''
);

/**
 * knownRedirectUrl - `rawUrl` if it is one of `candidates` and passes
 * `isAllowedRedirectUrl`, otherwise `''`. Used where the URL arrives from
 * the client (the `/feedback/check` skip branch), so it can only echo a
 * redirect the server itself handed out, never pick a new target.
 * @param {string} rawUrl - The client-supplied redirect URL.
 * @param {Array<string>} candidates - Server-known redirect URLs.
 * @param {Array<string>} allowedHosts - As for `isAllowedRedirectUrl`.
 * @returns {string}
 * @public
 */
const knownRedirectUrl = (rawUrl, candidates, allowedHosts) => (
  rawUrl && (candidates || []).includes(rawUrl) && isAllowedRedirectUrl(rawUrl, allowedHosts)
    ? rawUrl
    : ''
);

/**
 * hasNotEligibleError - Whether any entry of `errors` carries a `key` in
 * `notEligibleErrorCodes`. Entries that are not objects (e.g. a `null` from
 * a malformed `errors` query param, as in `?errors=[null]`) are treated as
 * non-matching instead of throwing, and `errors` itself is treated as empty
 * when it is not an array (e.g. `?errors=5` parses to a number).
 * @param {Array} errors - Parsed `errors` query param entries.
 * @param {Array<string>} notEligibleErrorCodes - Error codes that disqualify a user from feedback.
 * @returns {boolean}
 * @public
 */
const hasNotEligibleError = (errors, notEligibleErrorCodes) =>
  (Array.isArray(errors) ? errors : []).some((error) => notEligibleErrorCodes.includes(error?.key));

/**
 * isPlainObject - Whether `value` is a non-null, non-array object.
 * @param {*} value - The value to check.
 * @returns {boolean}
 * @public
 */
const isPlainObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * firstErrorKey - Safe accessor for the `key` of the first `errors` entry.
 * @param {Array} errors - Parsed `errors` query param entries.
 * @returns {string|undefined}
 * @public
 */
const firstErrorKey = (errors) => errors?.[0]?.key;

/**
 * firstErrorMessage - Safe accessor for the `message` of the first `errors` entry.
 * @param {Array} errors - Parsed `errors` query param entries.
 * @returns {string|undefined}
 * @public
 */
const firstErrorMessage = (errors) => errors?.[0]?.message;

/**
 * getVerifiedIdentity - Reads the caller's identity off the `User-Id`/
 * `Meeting-Id` headers that nginx's `auth_request` injects only after
 * bbb-web's `checkAuthorization` has validated the request's `sessionToken`
 * (and, unless the meeting opts out, its bbb-web session). These headers
 * are therefore the only trustworthy source of identity for a browser-
 * originated request — a client-supplied `userId`/`meetingId` in the query
 * string or body is not verified against BBB and must not be used instead.
 * @param {object} req - The Express request object.
 * @returns {{userId: string, meetingId: string}|null} - `null` if either
 *          header is missing (the request did not go through the
 *          authenticated nginx path).
 * @public
 */
const getVerifiedIdentity = (req) => {
  const userId = req.headers?.['user-id'];
  const meetingId = req.headers?.['meeting-id'];

  if (!userId || !meetingId) return null;

  return { userId, meetingId };
};

export default {
  ipFromRequest,
  shaHex,
  checksumAPI,
  isUrlChecksumValid,
  isEmpty,
  sortBy,
  hSetWithExpiration,
  redisStaleKeysCleanup,
  isAllowedRedirectUrl,
  firstAllowedRedirectUrl,
  knownRedirectUrl,
  hasNotEligibleError,
  isPlainObject,
  firstErrorKey,
  firstErrorMessage,
  getVerifiedIdentity,
};
