import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handle, SnippetSync } from "./index.mjs";
import { sha256Base64Url } from "./lib.mjs";

test("production home resolves the React index without a database-backed page gate", async () => {
  let assetUrl = "";
  const env = {
    DB: {},
    ASSETS: {
      async fetch(request) {
        assetUrl = request.url;
        return new Response("app", { status: 200 });
      },
    },
  };
  const request = new Request("https://linksaw.com/home/");

  const response = await handle(request, env);

  assert.equal(response.status, 200);
  assert.equal(assetUrl, "https://linksaw.com/react-shell.txt");
  assert.match(response.headers.get("Content-Type"), /^text\/html/);
});

test("vanilla host serves the frozen app without a database-backed page gate", async () => {
  const assets = [];
  const env = {
    DB: {},
    ASSETS: { async fetch(request) { assets.push(request.url); return new Response("vanilla", { status: 200 }); } },
  };
  const root = await handle(new Request("https://vanilla.linksaw.com/"), env);
  assert.equal(root.headers.get("Location"), "https://vanilla.linksaw.com/home/");
  const home = await handle(new Request("https://vanilla.linksaw.com/home/"), env);
  assert.equal(home.status, 200);
  const asset = await handle(new Request("https://vanilla.linksaw.com/app/app.js"), env);
  assert.equal(asset.status, 200);
  assert.deepEqual(assets, ["https://linksaw.com/app/", "https://linksaw.com/app/app.js"]);
});

test("vanilla sign-in returns to vanilla after using the production OAuth flow", async () => {
  let requestId = "";
  const env = {
    GOOGLE_CLIENT_ID: "client-id",
    GOOGLE_CLIENT_SECRET: "client-secret",
    PUBLIC_BASE_URL: "https://snippets-api.linksaw.com",
    DB: { prepare() { return { bind(id) { requestId = id; return { run: async () => ({}) }; } }; } },
  };
  const login = await handle(new Request("https://vanilla.linksaw.com/login"), { DB: {}, PUBLIC_BASE_URL: "https://snippets-api.linksaw.com" });
  assert.equal(login.headers.get("Location"), "https://snippets-api.linksaw.com/auth/web/start?client=vanilla");
  const start = await handle(new Request(login.headers.get("Location")), env);
  assert.equal(start.status, 302);
  assert.match(requestId, /^web_vanilla_/);
  assert.equal(new URL(start.headers.get("Location")).searchParams.get("state"), requestId);
});

test("web sign-in callback failures return to the app instead of exposing JSON", async () => {
  const env = { DB: { prepare() { throw new Error("database unavailable"); } } };
  const response = await handle(new Request("https://snippets-api.linksaw.com/auth/callback?state=web_test&code=google-code"), env);
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("Location"), "https://linksaw.com/home/?unavailable=1");
});

test("home route without a trailing slash has one canonical redirect", async () => {
  const response = await handle(new Request("https://linksaw.com/home"), { DB: {} });
  assert.equal(response.status, 308);
  assert.equal(response.headers.get("Location"), "https://linksaw.com/home/");
});

test("homepage stays available without querying the session database", async () => {
  let databaseWasRead = false;
  const env = {
    DB: { prepare() { databaseWasRead = true; throw new Error("database unavailable"); } },
    ASSETS: { async fetch() { return new Response("homepage", { status: 200 }); } },
  };
  const headers = { Cookie: `linksaw_session=${"a".repeat(64)}` };
  const response = await handle(new Request("https://linksaw.com/", { headers }), env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "homepage");
  assert.equal(databaseWasRead, false);
});

test("signed-out homepage is served directly as a static asset", async () => {
  let assetUrl = "";
  const env = {
    DB: {},
    ASSETS: {
      async fetch(request) {
        assetUrl = request.url;
        return new Response("homepage", { status: 200 });
      },
    },
  };

  const response = await handle(new Request("https://linksaw.com/"), env);

  assert.equal(response.status, 200);
  assert.equal(assetUrl, "https://linksaw.com/");
});

test("archived homepage uses Google's official sign-in artwork without changing the login route", async () => {
  const homepage = readFileSync(new URL("../web/archive/index.html", import.meta.url), "utf8");
  const button = readFileSync(new URL("../web/google-sign-in-light-pill-2x.png", import.meta.url));
  assert.match(homepage, /id="primary-cta" class="login" href="\/login"/);
  assert.match(homepage, /<img class="google-sign-in-button" src="\/google-sign-in-light-pill-2x\.png" width="180" height="40" alt="Sign in with Google">/);
  assert.doesNotMatch(homepage, /class="google-g"|Continue with Google/);
  assert.ok(button.length > 7000);
  assert.equal(button.subarray(1, 4).toString(), "PNG");
  const configuration = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  assert.match(configuration, /pattern = "linksaw\.com\/google-sign-in-light-pill-2x\.png"/);
});

test("privacy and terms are dedicated public pages linked from the archived homepage", async () => {
  let assetUrl = "";
  const env = {
    DB: {},
    ASSETS: { async fetch(request) { assetUrl = request.url; return new Response("privacy", { status: 200 }); } },
  };
  const response = await handle(new Request("https://linksaw.com/privacy"), env);
  assert.equal(response.status, 200);
  assert.equal(assetUrl, "https://linksaw.com/privacy/");

  const canonical = await handle(new Request("https://linksaw.com/privacy/"), env);
  assert.equal(canonical.status, 308);
  assert.equal(canonical.headers.get("Location"), "https://linksaw.com/privacy");

  const head = await handle(new Request("https://linksaw.com/privacy/", { method: "HEAD" }), env);
  assert.equal(head.status, 308);
  assert.equal(head.headers.get("Location"), "https://linksaw.com/privacy");

  const homepage = readFileSync(new URL("../web/archive/index.html", import.meta.url), "utf8");
  const privacy = readFileSync(new URL("../web/privacy/index.html", import.meta.url), "utf8");
  const terms = readFileSync(new URL("../web/terms/index.html", import.meta.url), "utf8");
  assert.match(homepage, /<h1 id="linksaw-title">Linksaw<\/h1>/);
  assert.match(homepage, /<p class="description">Snippets, notes, and links\.<\/p>/);
  assert.match(homepage, /<a href="\/privacy">Privacy<\/a>/);
  assert.match(homepage, /<a href="\/terms">Terms<\/a>/);
  assert.doesNotMatch(homepage, /data-legal="privacy"/);
  assert.doesNotMatch(homepage, /data-legal="terms"/);
  assert.match(privacy, /Account information/);
  assert.match(privacy, /How Linksaw uses Google user data/);
  assert.match(privacy, /does not request access to your Gmail/);
  assert.match(privacy, /Your content/);
  assert.match(privacy, /Sharing information/);
  assert.match(privacy, /Clipboard and device access/);
  assert.match(privacy, /Cookies and sessions/);
  assert.match(privacy, /Cloudflare/);
  assert.match(privacy, /delete your account/);
  assert.match(terms, /<h1>Terms of Service<\/h1>/);
  assert.match(terms, /Your content/);
  assert.match(terms, /Shared content/);
  assert.match(terms, /Acceptable use/);
  assert.match(terms, /Third-party services/);

  assetUrl = "";
  const termsResponse = await handle(new Request("https://linksaw.com/terms"), env);
  assert.equal(termsResponse.status, 200);
  assert.equal(assetUrl, "https://linksaw.com/terms/");

  const termsCanonical = await handle(new Request("https://linksaw.com/terms/", { method: "HEAD" }), env);
  assert.equal(termsCanonical.status, 308);
  assert.equal(termsCanonical.headers.get("Location"), "https://linksaw.com/terms");
});

test("mobile install assets are public static assets", async () => {
  const requested = [];
  const env = {
    DB: {},
    ASSETS: {
      async fetch(request) {
        requested.push(new URL(request.url).pathname);
        return new Response("asset", { status: 200 });
      },
    },
  };

  for (const path of ["/app/site.webmanifest", "/app/favicon.png", "/app/icon-192.png", "/app/icon-512.png"]) {
    const response = await handle(new Request(`https://linksaw.com${path}`), env);
    assert.equal(response.status, 200);
  }

  assert.deepEqual(requested, ["/app/site.webmanifest", "/app/favicon.png", "/app/icon-192.png", "/app/icon-512.png"]);
});

test("every browser module is served as a static asset", async () => {
  const requested = [];
  const env = {
    DB: {},
    ASSETS: { async fetch(request) { requested.push(new URL(request.url).pathname); return new Response("module", { status: 200 }); } },
  };

  const browserModules = [
    "/app/app.js", "/app/linkify.js", "/app/markdown.js", "/app/transfers.js", "/app/lucide-menu-icons.js",
    "/app/vendor/lucide/copy.js", "/app/vendor/lucide/create-element.js", "/app/vendor/lucide/default-attributes.js",
    "/app/vendor/lucide/external-link.js", "/app/vendor/lucide/pencil.js", "/app/vendor/lucide/share.js", "/app/vendor/lucide/trash.js",
  ];
  for (const path of browserModules) {
    const response = await handle(new Request(`https://linksaw.com${path}`), env);
    assert.equal(response.status, 200);
  }

  assert.deepEqual(requested, browserModules);
});

test("public share pages render without sign-in and escape snippet content", async () => {
  const env = {
    DB: {
      prepare(sql) {
        assert.match(sql, /FROM snippet_shares JOIN snippets/);
        return {
          bind(token) {
            assert.equal(token, "Ab3k9Qx7Lm2N4pRs");
        return { first: async () => ({ title: "Example <title>", body: `<script>alert("no")</script>\n\`README.md\`\nhttps://example.com/docs.\nhi@example.com\nCall (312) 555-1212 or +44 20 7946 0958.\n123 Main St, Suite 110,\nKingwood, TX 77339` }) };
          },
        };
      },
    },
  };

  const response = await handle(new Request("https://linksaw.com/s/Ab3k9Qx7Lm2N4pRs"), env);
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(response.headers.get("Content-Security-Policy"), /script-src 'nonce-/);
  assert.equal(response.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.match(html, /<link rel="icon" href="\/icon\.png" type="image\/png">/);
  assert.match(html, /<a class="home" href="https:\/\/linksaw\.com\/" aria-label="Linksaw home" data-tooltip="Linksaw home">/);
  assert.match(html, /<header class="topbar">[\s\S]*id="copy"/);
  assert.match(html, /@media\(max-width:700px\)\{\.topbar\{position:fixed;z-index:5;inset:auto 0 0;/);
  assert.match(html, /\.snippet-container\{padding:22px 22px calc\(88px \+ env\(safe-area-inset-bottom\)\)\}/);
  assert.match(html, /@media\(hover:none\),\(pointer:coarse\)\{\[data-tooltip\]::after\{display:none\}\}/);
  assert.match(html, /<article class="snippet-container"><h1 class="title"[\s\S]*<div id="snippet-content" class="content">/);
  assert.match(html, /\.snippet-container\{width:min\(900px,100%\);margin:0 auto;padding:8px 36px 48px\}/);
  assert.doesNotMatch(html, /border-bottom/);
  assert.match(html, /aria-live="polite"[\s\S]*Copied to clipboard/);
  assert.match(html, /m20 6-11 11-5/);
  assert.match(html, /Could not copy to clipboard/);
  assert.doesNotMatch(html, />Copied<\/div>/);
  assert.doesNotMatch(html, /\stitle=/);
  assert.match(html, /transition-delay:\.45s/);
  assert.match(html, /Example &lt;title&gt;/);
  assert.match(html, /&lt;script&gt;alert\(&quot;no&quot;\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /href="https:\/\/example\.com\/docs"/);
  assert.doesNotMatch(html, /href="https:\/\/README\.md"/);
  assert.doesNotMatch(html, /href="https:\/\/example\.com\/docs`"/);
  assert.match(html, /href="tel:3125551212"[^>]*>\(312\) 555-1212<\/a>/);
  assert.match(html, /href="tel:\+442079460958"[^>]*>\+44 20 7946 0958<\/a>/);
  assert.match(html, /href="mailto:hi@example\.com"[^>]*>hi@example\.com<\/a>/);
  assert.match(html, /href="https:\/\/www\.google\.com\/maps\/search\/\?api=1&amp;query=123%20Main%20St%2C%20Suite%20110%20Kingwood%2C%20TX%2077339" target="_blank" rel="noopener noreferrer"[^>]*>123 Main St, Suite 110,<br>Kingwood, TX 77339<\/a>/);
  assert.match(html, /<textarea id="snippet-source" hidden>&lt;script&gt;alert/);
  assert.match(html, /document\.getElementById\("snippet-source"\)\.value/);
  assert.match(html, /text-decoration-thickness:1\.2px[\s\S]*text-decoration-skip-ink:none[\s\S]*word-break:break-word/);
});

test("public share keeps a title that matches its content", async () => {
  const env = {
    DB: { prepare() { return { bind() { return { first: async () => ({ title: "Same", body: "Same" }) }; } }; } },
  };

  const response = await handle(new Request("https://linksaw.com/s/Ab3k9Qx7Lm2N4pRs"), env);
  const html = await response.text();

  assert.match(html, /<h1 class="title">Same<\/h1>/);
  assert.doesNotMatch(html, /<h1 class="title" hidden>/);
});

test("title-only public shares do not repeat the title as content", async () => {
  const env = {
    DB: { prepare() { return { bind() { return { first: async () => ({ title: "Only a title", body: "" }) }; } }; } },
  };

  const response = await handle(new Request("https://linksaw.com/s/Ab3k9Qx7Lm2N4pRs"), env);
  const html = await response.text();

  assert.match(html, /<h1 class="title">Only a title<\/h1>/);
  assert.match(html, /<div id="snippet-content" class="content" hidden><\/div>/);
  assert.match(html, /const content=document\.getElementById\("snippet-source"\)\.value;/);
  assert.doesNotMatch(html, /textContent\|\|document\.querySelector\("\.title"\)/);
});

test('private deep links serve the app shell and preserve the visible URL', async () => {
  const id = '12345678-1234-1234-1234-123456789abc';
  const assets = [];
  const env = {
    DB: { prepare() { return { bind() { return { first: async () => ({ id: 'user' }) }; } }; } },
    ASSETS: { async fetch(request) { assets.push(request.url); return new Response('app'); } },
  };
  for (const path of [`/home/s/${id}`, '/home/new']) {
    const response = await handle(new Request(`https://linksaw.com${path}`), env);
    assert.equal(response.status, 200);
  }
  assert.deepEqual(assets, ['https://linksaw.com/react-shell.txt', 'https://linksaw.com/react-shell.txt']);
});

test('legacy app links redirect to canonical home routes', async () => {
  const id = '12345678-1234-1234-1234-123456789abc';
  const response = await handle(new Request(`https://linksaw.com/app/snippets/${id}`), { DB: {} });
  assert.equal(response.status, 308);
  assert.equal(response.headers.get('Location'), `https://linksaw.com/home/?snippet=${id}`);
});

test('authenticated users can read and update their autocomplete trigger', async () => {
  let saved = ';';
  const env = {
    DB: {
      prepare(sql) {
        const statement = { bind(...values) {
          if (sql.startsWith('SELECT') && sql.includes('FROM sessions')) return { first: async () => ({ id: 'user', email: 'user@example.com' }) };
          if (sql.includes('SELECT autocomplete_trigger')) return { first: async () => ({ autocomplete_trigger: saved }) };
          if (sql.includes('INSERT INTO user_preferences')) return { run: async () => { saved = values[1]; } };
          throw new Error(`Unexpected SQL: ${sql}`);
        } };
        if (sql.includes('CREATE TABLE IF NOT EXISTS user_preferences')) statement.run = async () => ({});
        return statement;
      },
    },
  };
  const auth = { Authorization: `Bearer ${'a'.repeat(64)}` };
  const getResponse = await handle(new Request('https://snippets-api.linksaw.com/preferences', { headers: auth }), env);
  assert.deepEqual(await getResponse.json(), { autocompleteTrigger: ';' });
  const putResponse = await handle(new Request('https://snippets-api.linksaw.com/preferences', {
    method: 'PUT', headers: { ...auth, Origin: 'https://linksaw.com', 'Content-Type': 'application/json' }, body: JSON.stringify({ autocompleteTrigger: ';;' }),
  }), env);
  assert.equal(putResponse.status, 200);
  assert.deepEqual(await putResponse.json(), { autocompleteTrigger: ';;' });
  assert.equal(saved, ';;');
  const shortcutResponse = await handle(new Request('https://snippets-api.linksaw.com/preferences', {
    method: 'PUT', headers: { ...auth, Origin: 'https://linksaw.com', 'Content-Type': 'application/json' }, body: JSON.stringify({ autocompleteTrigger: 'keys:Shift+Meta+V' }),
  }), env);
  assert.equal(shortcutResponse.status, 200);
  assert.deepEqual(await shortcutResponse.json(), { autocompleteTrigger: 'keys:Shift+Meta+V' });
  assert.equal(saved, 'keys:Shift+Meta+V');
  const vanillaResponse = await handle(new Request('https://snippets-api.linksaw.com/preferences', {
    method: 'PUT', headers: { Cookie: `linksaw_session=${'a'.repeat(64)}`, Origin: 'https://vanilla.linksaw.com', 'Content-Type': 'application/json' }, body: JSON.stringify({ autocompleteTrigger: ';;' }),
  }), env);
  assert.equal(vanillaResponse.status, 200);
  const tooLongResponse = await handle(new Request('https://snippets-api.linksaw.com/preferences', {
    method: 'PUT', headers: { ...auth, Origin: 'https://linksaw.com', 'Content-Type': 'application/json' }, body: JSON.stringify({ autocompleteTrigger: 'four' }),
  }), env);
  assert.equal(tooLongResponse.status, 400);
});

test('signed-in identity includes the display name and avatar', async () => {
  const user = { id: 'user', email: 'user@example.com', display_name: 'Example User', avatar_url: 'https://example.com/avatar.jpg' };
  const env = {
    DB: {
      prepare(sql) {
        assert.match(sql, /avatar_url/);
        return { bind() { return { first: async () => user }; } };
      },
    },
  };
  const response = await handle(new Request('https://snippets-api.linksaw.com/me', {
    headers: { Authorization: `Bearer ${'a'.repeat(64)}` },
  }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { user });
});

test('a configured Linksaw API key is stored by hash and attached to the existing owner', async () => {
  const token = 'lsw_examplekey1';
  const tokenHash = await sha256Base64Url(token);
  const user = { id: 'user', email: 'user@example.com', display_name: 'Example User', avatar_url: null };
  let storedKey;
  const env = {
    SHORTCUT_API_KEY_HASH: tokenHash,
    DB: {
      prepare(sql) {
        if (sql.startsWith('CREATE TABLE')) return { run: async () => ({}) };
        if (sql.includes('FROM api_keys JOIN users')) return { bind() { return { first: async () => null }; } };
        if (sql.includes('FROM users LEFT JOIN') && sql.includes('ORDER BY')) return { first: async () => user };
        if (sql.startsWith('INSERT OR IGNORE INTO api_keys')) {
          return { bind(...values) { storedKey = values; return { run: async () => ({}) }; } };
        }
        throw new Error(`Unexpected SQL: ${sql}`);
      },
    },
  };
  const response = await handle(new Request('https://snippets-api.linksaw.com/me', {
    headers: { Authorization: `Bearer ${token}` },
  }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { user });
  assert.equal(storedKey[0], tokenHash);
  assert.equal(storedKey[1], user.id);
  assert.equal(typeof storedKey[2], 'number');
});

test('account deletion requires typed confirmation and removes all owned data', async () => {
  let deleted = [];
  const env = {
    DB: {
      prepare(sql) {
        return { bind(...values) {
          if (sql.startsWith('SELECT') && sql.includes('FROM sessions')) return { first: async () => ({ id: 'user', email: 'user@example.com' }) };
          return { sql, values };
        } };
      },
      async batch(statements) { deleted = statements; return statements.map(() => ({ success: true })); },
    },
  };
  const headers = {
    Cookie: `linksaw_session=${'a'.repeat(64)}`,
    Origin: 'https://linksaw.com',
    'Content-Type': 'application/json',
  };
  const rejected = await handle(new Request('https://snippets-api.linksaw.com/me', {
    method: 'DELETE', headers, body: JSON.stringify({ confirmation: 'DELETE' }),
  }), env);
  assert.equal(rejected.status, 400);
  assert.equal(deleted.length, 0);

  const response = await handle(new Request('https://snippets-api.linksaw.com/me', {
    method: 'DELETE', headers, body: JSON.stringify({ confirmation: 'delete' }),
  }), env);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Set-Cookie'), /Max-Age=0/);
  assert.deepEqual(deleted.map(statement => statement.sql), [
    'DELETE FROM details WHERE snippet_id IN (SELECT id FROM snippets WHERE owner_id = ?)',
    'DELETE FROM snippet_shares WHERE owner_id = ?',
    'DELETE FROM deleted_snippets WHERE owner_id = ?',
    'DELETE FROM snippets WHERE owner_id = ?',
    'DELETE FROM user_preferences WHERE user_id = ?',
    'DELETE FROM user_profiles WHERE user_id = ?',
    'DELETE FROM api_keys WHERE user_id = ?',
    'DELETE FROM sessions WHERE user_id = ?',
    'DELETE FROM login_requests WHERE user_id = ?',
    'DELETE FROM users WHERE id = ?',
  ]);
  assert.ok(deleted.every(statement => statement.values[0] === 'user'));
});

test('snippet deletion returns the exact stored record needed for undo', async () => {
  const id = '12345678-1234-1234-1234-123456789abc';
  const stored = { id, title: 'Private name', body: 'Exact\ntext', created_at: 100, updated_at: 200, version: 0, share_token: 'Ab3k9Qx7Lm2N4pRs' };
  let deletedStatements = [];
  const env = {
    DB: {
      prepare(sql) {
        if (sql.startsWith('CREATE TABLE')) return { run: async () => ({}) };
        return { bind(...values) {
          if (sql.includes('FROM sessions')) return { first: async () => ({ id: 'user', email: 'user@example.com' }) };
          if (sql.includes('LEFT JOIN snippet_shares') && sql.includes('WHERE snippets.id')) return { first: async () => stored };
          return { sql, values };
        } };
      },
      async batch(statements) { deletedStatements = statements; return statements.map(() => ({ success: true })); },
    },
  };
  const response = await handle(new Request(`https://snippets-api.linksaw.com/snippets/${id}`, {
    method: 'DELETE',
    headers: { Cookie: `linksaw_session=${'a'.repeat(64)}`, Origin: 'https://linksaw.com' },
  }), env);

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, deleted: stored });
  assert.deepEqual(deletedStatements.map(statement => statement.sql), [
    'INSERT OR REPLACE INTO deleted_snippets(id, owner_id, title, body, created_at, updated_at, version, share_token, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    'DELETE FROM details WHERE snippet_id = ?',
    'DELETE FROM snippet_shares WHERE snippet_id = ? AND owner_id = ?',
    'DELETE FROM snippets WHERE id = ? AND owner_id = ?',
    'INSERT INTO snippet_changes(owner_id, snippet_id, action, changed_at) VALUES (?, ?, ?, ?)',
  ]);
});

test('undo restores identity, position timestamps, custom name, content, and share token', async () => {
  const id = '12345678-1234-1234-1234-123456789abc';
  const stored = { id, title: 'Private name', body: 'Exact\ntext', created_at: 100, updated_at: 200, share_token: 'Ab3k9Qx7Lm2N4pRs' };
  let restoredStatements = [];
  const env = {
    DB: {
      prepare(sql) {
        if (sql.startsWith('CREATE TABLE')) return { run: async () => ({}) };
        return { bind(...values) {
          if (sql.includes('FROM sessions')) return { first: async () => ({ id: 'user', email: 'user@example.com' }) };
          if (sql.includes('FROM deleted_snippets')) return { first: async () => null };
          if (sql === 'SELECT id FROM snippets WHERE id = ?') return { first: async () => null };
          return { sql, values };
        } };
      },
      async batch(statements) { restoredStatements = statements; return statements.map(() => ({ success: true })); },
    },
  };
  const response = await handle(new Request(`https://snippets-api.linksaw.com/snippets/${id}/restore`, {
    method: 'POST',
    headers: { Cookie: `linksaw_session=${'a'.repeat(64)}`, Origin: 'https://linksaw.com', 'Content-Type': 'application/json' },
    body: JSON.stringify(stored),
  }), env);

  assert.equal(response.status, 200);
  assert.deepEqual(restoredStatements.map(statement => statement.sql), [
    'INSERT INTO snippets(id, owner_id, title, body, created_at, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?)',
    'INSERT OR IGNORE INTO snippet_revisions(snippet_id, owner_id, version, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    'INSERT INTO snippet_shares(token, snippet_id, owner_id, created_at) VALUES (?, ?, ?, ?)',
    'INSERT INTO snippet_changes(owner_id, snippet_id, action, changed_at) VALUES (?, ?, ?, ?)',
  ]);
  assert.deepEqual(restoredStatements[0].values, [id, 'user', stored.title, stored.body, stored.created_at, stored.updated_at, 0]);
  assert.deepEqual(restoredStatements[1].values, [id, 'user', 0, stored.title, stored.body, stored.updated_at]);
  assert.deepEqual(restoredStatements[2].values, [stored.share_token, id, 'user', stored.created_at]);
});

test('recently deleted snippets can be listed and restored from server storage', async () => {
  const id = '12345678-1234-1234-1234-123456789abc';
  const stored = { id, title: 'Private name', body: 'Exact text', created_at: 100, updated_at: 200, version: 3, share_token: 'Ab3k9Qx7Lm2N4pRs', deleted_at: 300 };
  let restoredStatements = [];
  const env = {
    DB: {
      prepare(sql) {
        if (sql.startsWith('CREATE TABLE')) return { run: async () => ({}) };
        return { bind(...values) {
          if (sql.includes('FROM sessions')) return { first: async () => ({ id: 'user', email: 'user@example.com' }) };
          if (sql.startsWith('DELETE FROM deleted_snippets WHERE owner_id') && sql.includes('deleted_at')) return { run: async () => ({ meta: { changes: 0 } }) };
          if (sql.startsWith('SELECT id, title, body') && sql.includes('FROM deleted_snippets') && sql.includes('ORDER BY')) return { all: async () => ({ results: [stored] }) };
          if (sql.startsWith('SELECT id, title, body') && sql.includes('FROM deleted_snippets')) return { first: async () => stored };
          if (sql === 'SELECT id FROM snippets WHERE id = ?') return { first: async () => null };
          if (sql.includes('LEFT JOIN snippet_shares') && sql.includes('WHERE snippets.id')) return { first: async () => ({ ...stored, can_undo: 0, can_redo: 0 }) };
          return { sql, values };
        } };
      },
      async batch(statements) { restoredStatements = statements; return statements.map(() => ({ success: true })); },
    },
  };
  const headers = { Cookie: `linksaw_session=${'a'.repeat(64)}`, Origin: 'https://linksaw.com' };
  const list = await handle(new Request('https://snippets-api.linksaw.com/deleted-snippets', { headers }), env);
  assert.deepEqual(await list.json(), { snippets: [stored] });
  const restored = await handle(new Request(`https://snippets-api.linksaw.com/deleted-snippets/${id}/restore`, { method: 'POST', headers }), env);
  assert.equal(restored.status, 200);
  assert.deepEqual(restoredStatements.map(statement => statement.sql), [
    'INSERT INTO snippets(id, owner_id, title, body, created_at, updated_at, version) VALUES (?, ?, ?, ?, ?, ?, ?)',
    'INSERT OR IGNORE INTO snippet_revisions(snippet_id, owner_id, version, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    'INSERT INTO snippet_shares(token, snippet_id, owner_id, created_at) VALUES (?, ?, ?, ?)',
    'INSERT INTO snippet_changes(owner_id, snippet_id, action, changed_at) VALUES (?, ?, ?, ?)',
    'DELETE FROM deleted_snippets WHERE id = ? AND owner_id = ?',
  ]);
});

test('snippet updates require the current version and return the stored row on conflict', async () => {
  const id = '12345678-1234-1234-1234-123456789abc';
  const current = { id, title: 'Remote name', body: 'Remote text', created_at: 100, updated_at: 250, version: 4, share_token: null, can_undo: 1, can_redo: 0 };
  const env = {
    DB: {
      prepare(sql) {
        if (sql.startsWith('CREATE TABLE')) return { run: async () => ({}) };
        return { bind() {
          if (sql.includes('FROM sessions')) return { first: async () => ({ id: 'user', email: 'user@example.com' }) };
          if (sql.startsWith('SELECT id, title, body, version FROM snippets')) return { first: async () => current };
          if (sql.includes('LEFT JOIN snippet_shares') && sql.includes('WHERE snippets.id')) return { first: async () => current };
          throw new Error(`Unexpected SQL: ${sql}`);
        } };
      },
    },
  };
  const headers = { Cookie: `linksaw_session=${'a'.repeat(64)}`, Origin: 'https://linksaw.com', 'Content-Type': 'application/json' };
  const missing = await handle(new Request(`https://snippets-api.linksaw.com/snippets/${id}`, {
    method: 'PUT', headers, body: JSON.stringify({ title: 'Local', body: 'Draft' }),
  }), env);
  assert.equal(missing.status, 428);

  const stale = await handle(new Request(`https://snippets-api.linksaw.com/snippets/${id}`, {
    method: 'PUT', headers, body: JSON.stringify({ title: 'Local', body: 'Draft', version: 3 }),
  }), env);
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), { error: 'Snippet changed elsewhere', conflict: true, snippet: { ...current, can_undo: true, can_redo: false, details: [] } });
});

test('change feed returns only changes after the client cursor', async () => {
  const id = '12345678-1234-1234-1234-123456789abc';
  const env = {
    DB: {
      prepare(sql) {
        if (sql.startsWith('CREATE TABLE')) return { run: async () => ({}) };
        return { bind(...values) {
          if (sql.includes('FROM sessions')) return { first: async () => ({ id: 'user', email: 'user@example.com' }) };
          if (sql.includes('FROM snippet_changes LEFT JOIN snippets')) return { all: async () => ({ results: [
            { sequence: 8, snippet_id: id, action: 'upsert', id, title: 'Changed', body: 'Only this row', created_at: 1, updated_at: 2, version: 3, share_token: null, can_undo: 1, can_redo: 0 },
            { sequence: 9, snippet_id: 'deleted-id', action: 'delete', id: null },
          ] }) };
          return { sql, values };
        } };
      },
    },
  };
  const response = await handle(new Request('https://snippets-api.linksaw.com/snippet-changes?after=7', {
    headers: { Cookie: `linksaw_session=${'a'.repeat(64)}` },
  }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.cursor, 9);
  assert.equal(body.more, false);
  assert.deepEqual(body.changes.map(change => [change.sequence, change.action, change.snippet?.title || null]), [
    [8, 'upsert', 'Changed'],
    [9, 'delete', null],
  ]);
});

test('per-user sync object caches full libraries and invalidates them after writes', async () => {
  const values = new Map();
  let libraryReads = 0;
  const state = {
    storage: {
      get: async key => values.get(key),
      put: async (key, value) => values.set(key, value),
      delete: async key => values.delete(key),
    },
    getWebSockets: () => [],
  };
  const env = { DB: { prepare(sql) {
    return { bind() {
      if (sql.includes('FROM snippets LEFT JOIN snippet_shares')) return { all: async () => { libraryReads += 1; return { results: [
        { id: 'snippet', title: 'Cached', body: 'Text', created_at: 1, updated_at: 2, version: 0, share_token: null, can_undo: 0, can_redo: 0 },
      ] }; } };
      if (sql.startsWith('SELECT sequence FROM snippet_changes')) return { first: async () => ({ sequence: 4 }) };
      throw new Error(`Unexpected SQL: ${sql}`);
    } };
  } } };
  const sync = new SnippetSync(state, env);
  const request = new Request('https://linksaw-sync/library', { headers: { 'X-Linksaw-User': 'user' } });

  assert.equal((await (await sync.fetch(request)).json()).cursor, 4);
  assert.equal((await (await sync.fetch(request)).json()).snippets[0].title, 'Cached');
  assert.equal(libraryReads, 1);

  await sync.fetch(new Request('https://linksaw-sync/change', { method: 'POST' }));
  await sync.fetch(request);
  assert.equal(libraryReads, 2);
});

test("unknown paths and retired website links stay offline", async () => {
  for (const path of ["/hi", "/archive/", "/website", "/?website=1", "/snippets"]) {
    const response = await handle(new Request("https://linksaw.com" + path), { DB: {} });
    assert.equal(response.status, 404);
  }
});

test("retired help addresses return to the notebook", async () => {
  for (const path of ["/help", "/help/"]) {
    const response = await handle(new Request("https://linksaw.com" + path), { DB: {} });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), "https://linksaw.com/");
  }
});
