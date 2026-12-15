import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { AddressError, classifyAddress, createAddressPolicy, parseServerUrl } from '../core/address-policy.js';
import { discover, Navidrome, SubsonicError, tokenFromPassword } from '../core/subsonic.js';
import { startFakeNavidrome } from './fake-navidrome.js';

describe('server addresses', () => {
  test('are normalised', () => {
    assert.equal(parseServerUrl('music.example.org'), 'https://music.example.org');
    assert.equal(parseServerUrl(' http://box:4533/navidrome/?x=1 '), 'http://box:4533/navidrome');
  });

  test('refuse other schemes and embedded credentials', () => {
    assert.throws(() => parseServerUrl('file:///etc/passwd'), AddressError);
    assert.throws(() => parseServerUrl('https://me:pw@example.org'), AddressError);
    assert.throws(() => parseServerUrl(''), AddressError);
  });

  test('are classified, including IPv4 written as IPv6', () => {
    assert.equal(classifyAddress('93.184.216.34'), 'public');
    assert.equal(classifyAddress('192.168.1.10'), 'local');
    assert.equal(classifyAddress('::ffff:127.0.0.1'), 'local');
    assert.equal(classifyAddress('::1'), 'local');
    assert.equal(classifyAddress('100.101.102.103'), 'local');
    assert.equal(classifyAddress('169.254.169.254'), 'blocked');
    assert.equal(classifyAddress('::ffff:169.254.169.254'), 'blocked');
    assert.equal(classifyAddress('0.0.0.0'), 'blocked');
  });

  test('private addresses need the operator to vouch for them', () => {
    const open = createAddressPolicy();
    assert.throws(() => open.guard('http://127.0.0.1:4533'), AddressError);
    assert.throws(() => open.guard('http://[::1]:4533'), AddressError);
    assert.throws(() => open.guard('http://2130706433'), AddressError);

    const listed = createAddressPolicy({ allowed: ['http://192.168.1.10:4533'] });
    assert.doesNotThrow(() => listed.guard('http://192.168.1.10:4533'));
    assert.throws(() => listed.guard('http://192.168.1.11:4533'), AddressError);

    const locked = createAddressPolicy({ lockedUrl: 'http://navidrome:4533' });
    assert.doesNotThrow(() => locked.guard('http://navidrome:4533'));
    assert.throws(() => locked.guard('https://music.example.org'), AddressError);
  });

  test('a public name that resolves to a local address is refused at connect time', async () => {
    const lookup = createAddressPolicy().guard('http://localhost.example');
    await assert.rejects(new Promise((resolve, reject) => {
      lookup('localhost', { all: true }, (error, value) => (error ? reject(error) : resolve(value)));
    }), AddressError);
  });
});

describe('client', () => {
  let fake;
  let policy;
  before(async () => {
    fake = await startFakeNavidrome({ songs: 5 });
    policy = createAddressPolicy({ allowed: [fake.url] });
  });
  after(() => fake.close());

  const client = (auth, extensions) => new Navidrome({ baseUrl: fake.url, auth, policy, extensions });

  test('turns a password into a salted token', () => {
    const { salt, token } = tokenFromPassword('sesame');
    assert.equal(token, createHash('md5').update(`sesame${salt}`).digest('hex'));
    assert.notEqual(tokenFromPassword('sesame').salt, salt);
  });

  test('sends the token, a constant client name and User-Agent, never the password', async () => {
    fake.state.requests.length = 0;
    await client({ username: 'alice', ...tokenFromPassword('wonderland') }).call('ping');
    const [request] = fake.state.requests;
    assert.equal(request.params.get('c'), 'Coax');
    assert.match(request.headers['user-agent'], /^Coax\//);
    assert.equal(request.params.get('p'), null);
    assert.ok(request.params.get('t'));
  });

  test('sends an API key on its own', async () => {
    fake.state.requests.length = 0;
    await client({ apiKey: 'nds_key_alice' }).call('ping');
    const [{ params }] = fake.state.requests;
    assert.equal(params.get('apiKey'), 'nds_key_alice');
    for (const name of ['u', 't', 's', 'p']) assert.equal(params.get(name), null);
  });

  test('uses a form post only when the server advertises it', async () => {
    fake.state.requests.length = 0;
    await client({ apiKey: 'nds_key_alice' }).call('ping');
    await client({ apiKey: 'nds_key_alice' }, { formPost: [1] }).call('ping');
    assert.deepEqual(fake.state.requests.map((r) => r.method), ['GET', 'POST']);
  });

  test('reports failures with the Subsonic code and does not retry', async () => {
    fake.state.requests.length = 0;
    await assert.rejects(
      client({ username: 'alice', ...tokenFromPassword('wrong') }).call('ping'),
      (error) => error instanceof SubsonicError && error.code === 40 && error.isAuthFailure,
    );
    assert.equal(fake.state.requests.length, 1);
  });

  test('discovers extensions without sending credentials', async () => {
    fake.state.requests.length = 0;
    const found = await discover(fake.url, policy);
    assert.equal(found.baseUrl, fake.url);
    assert.ok(found.extensions.apiKeyAuthentication);
    const [{ params }] = fake.state.requests;
    for (const name of ['u', 't', 's', 'apiKey']) assert.equal(params.get(name), null);
  });

  test('follows a redirect only to somewhere the policy permits', async () => {
    const redirector = http.createServer((req, res) => {
      res.writeHead(301, { location: req.url.startsWith('/inside') ? 'http://169.254.169.254/rest/x' : `${fake.url}${req.url}` });
      res.end();
    });
    await new Promise((resolve) => redirector.listen(0, '127.0.0.1', resolve));
    const from = `http://127.0.0.1:${redirector.address().port}`;
    const both = createAddressPolicy({ allowed: [from, fake.url] });
    assert.equal((await discover(from, both)).baseUrl, fake.url);
    await assert.rejects(discover(`${from}/inside`, both), AddressError);
    redirector.close();
  });
});
