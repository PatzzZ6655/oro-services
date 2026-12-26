import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  hashQuoteToken,
  isQuoteTokenShape,
  mintQuoteToken,
  quoteTokenHashesEqual,
  quoteTokenLookupHash,
  QUOTE_TOKEN_BYTES,
} from "@/lib/platform/quotes/online/index";

const migration = readFileSync(new URL("../db/migrations/057_online_quotations.sql", import.meta.url), "utf8");

test("minted quotation tokens are high-entropy, URL-safe, and stored only as SHA-256 hashes", () => {
  const token = mintQuoteToken();
  assert.equal(QUOTE_TOKEN_BYTES >= 32, true);
  assert.equal(isQuoteTokenShape(token), true);
  assert.equal(token.length >= 43, true);
  assert.match(token, /^[A-Za-z0-9_-]+$/);
  const hash = hashQuoteToken(token);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.notEqual(hash, token);
  assert.equal(quoteTokenLookupHash(token), hash);
  assert.equal(quoteTokenHashesEqual(hash, hashQuoteToken(token)), true);
  assert.notEqual(mintQuoteToken(), token);
});

test("token lookup fails closed on missing, short, or tampered values", () => {
  const token = mintQuoteToken();
  assert.equal(quoteTokenLookupHash(""), null);
  assert.equal(quoteTokenLookupHash(null), null);
  assert.equal(quoteTokenLookupHash("short"), null);
  assert.equal(quoteTokenLookupHash(`${token}!`), null);
  assert.equal(quoteTokenLookupHash(token.slice(0, 20)), null);
  const tampered = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`;
  assert.notEqual(hashQuoteToken(tampered), hashQuoteToken(token));
  assert.equal(quoteTokenHashesEqual(hashQuoteToken(tampered), hashQuoteToken(token)), false);
});

test("the online quotation migration is additive, hashed, and never applied to production", () => {
  assert.match(migration, /CREATE TABLE IF NOT EXISTS platform\.quote_links/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS platform\.quote_otp_challenges/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS platform\.quote_acceptance_audit/);
  assert.match(migration, /org_id text NOT NULL DEFAULT 'oro'/);
  assert.match(migration, /legal_entity_id text NOT NULL CHECK \(legal_entity_id IN \('emoro', 'emporo'\)\)/);
  assert.match(migration, /business text NOT NULL CHECK \(business IN \('emoro', 'emporo'\)\)/);
  assert.match(migration, /token_hash text NOT NULL/);
  assert.match(migration, /code_hash text NOT NULL/);
  assert.match(migration, /status IN \('draft', 'published', 'accepted', 'declined', 'withdrawn', 'expired'\)/);
  assert.match(migration, /never production/);
  assert.match(migration, /does not apply it to Neon/);
  assert.doesNotMatch(migration, /DROP TABLE|DELETE FROM|TRUNCATE|ALTER TABLE/);
  assert.doesNotMatch(migration, /token text NOT NULL/);
  assert.doesNotMatch(migration, /tenant_id text/);
});
