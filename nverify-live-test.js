#!/usr/bin/env node
/**
 * nverify-live-test.js
 *
 * Live test for the Numberverify HTTP endpoint behind the Cloudflare tunnel.
 *
 * Usage:
 *   node nverify-live-test.js
 *
 * It reads (in priority order): CLI args > env vars > prompts.
 *   API_KEY   : the x-api-key you got from .nverify start
 *   BASE_URL  : e.g. https://fiazzymd.fiazzytech.live
 *   GROUP_NAME: the name you registered with .nverify add <name>
 *   NUMBER    : a phone number to check (digits with country code)
 *
 * Examples:
 *   node nverify-live-test.js
 *   API_KEY=abc123 BASE_URL=https://fiazzymd.fiazzytech.live GROUP_NAME=fiazzyupdates NUMBER=2349019162253 node nverify-live-test.js
 */

const https = require('https');
const readline = require('readline');

function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => rl.question(question, (a) => { rl.close(); resolve(a.trim()); }));
}

function requestJson(url, apiKey) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'x-api-key': apiKey } }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          resolve({ status: res.statusCode, body: parsed });
        } catch (e) {
          resolve({ status: res.statusCode, body: data });
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(15000, () => { req.destroy(new Error('timeout after 15s')); });
  });
}

async function main() {
  const arg = (i) => process.argv[i + 2] || '';

  let apiKey = process.env.API_KEY || arg(0);
  let baseUrl = process.env.BASE_URL || arg(1);
  let group = process.env.GROUP_NAME || arg(2);
  let number = process.env.NUMBER || arg(3);

  if (!apiKey) apiKey = await ask('API key (from .nverify start): ');
  if (!baseUrl) baseUrl = await ask('Base URL (e.g. https://fiazzymd.fiazzytech.live): ');
  if (!group) group = await ask('Group name (registered with .nverify add): ');
  if (!number) number = await ask('Number to check (e.g. 2349019162253): ');

  if (!apiKey || !baseUrl || !group || !number) {
    console.error('❌ Missing required input.');
    process.exit(1);
  }

  baseUrl = baseUrl.replace(/\/+$/, '');
  const url = `${baseUrl}/verify?group=${encodeURIComponent(group)}&number=${encodeURIComponent(number)}`;

  console.log(`\n🔍 Testing: GET ${url}\nHeader: x-api-key: ${apiKey.slice(0, 6)}…${apiKey.slice(-4)}\n`);

  // 1) Health check first
  try {
    const health = await requestJson(`${baseUrl}/health`, apiKey);
    console.log(`🩺 /health -> ${health.status} ${JSON.stringify(health.body)}`);
  } catch (e) {
    console.log(`🩺 /health -> ❌ ${e.message}`);
  }

  // 2) Verify endpoint
  try {
    const res = await requestJson(url, apiKey);
    console.log(`\n✅ /verify -> HTTP ${res.status}`);
    console.log(JSON.stringify(res.body, null, 2));
    if (res.body && res.body.exists === true) console.log('\n🎉 Member found!');
    else if (res.body && res.body.exists === false) console.log('\n❌ Number NOT in the group.');
  } catch (e) {
    console.log(`\n❌ /verify failed: ${e.message}`);
  }

  console.log('\nDone.');
}

main().catch((e) => { console.error(e); process.exit(1); });
