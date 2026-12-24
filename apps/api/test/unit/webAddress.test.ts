/** Which addresses an owner's webhook may lead to. The list of what must be refused is the point of this file. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checkWebhookUrl, isPublicAddress } from '../../src/lib/webAddress.ts';

const PRIVATE = [
  '127.0.0.1', '127.255.255.254', '0.0.0.0', '0.1.2.3', '10.0.0.1', '10.255.255.255', '100.64.0.1', '100.127.255.255', '169.254.169.254', '169.254.0.1',
  '172.16.0.1', '172.31.255.255', '192.0.0.192', '192.0.2.1', '192.168.1.1', '192.88.99.1', '198.18.0.1', '198.19.255.255', '198.51.100.1', '203.0.113.1',
  '224.0.0.1', '239.1.1.1', '240.0.0.1', '255.255.255.255', '168.63.129.16',
  '::', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:8.8.8.8', '::127.0.0.1', '64:ff9b::7f00:1', '64:ff9b::8.8.8.8', '64:ff9b:1::1', '100::1',
  'fe80::1', 'fe80::1%eth0', 'fec0::1', 'fc00::1', 'fd00:ec2::254', 'fd12:3456::1', 'ff02::1', '2001:db8::1', '2001::1', '2001:10::1', '2002:7f00:1::', '3fff::1', '5f00::1',
  '', 'localhost', '1.2.3', '999.1.1.1', '2001:4860:4860::8888%1',
];
const PUBLIC = ['8.8.8.8', '1.1.1.1', '100.63.255.255', '100.128.0.1', '172.15.255.255', '172.32.0.1', '192.0.1.1', '198.20.0.1', '223.255.255.255', '9.255.255.255', '11.0.0.1',
  '2001:4860:4860::8888', '2606:4700:4700::1111', '2a00:1450:4001:81b::200e'];

describe('webhook addresses', () => {
  it('refuses everything that is not the public internet', () => { for (const ip of PRIVATE) assert.equal(isPublicAddress(ip), false, ip); });
  it('allows the public internet, up to the edge of each block', () => { for (const ip of PUBLIC) assert.equal(isPublicAddress(ip), true, ip); });

  it('reads the URL the way the connection will', () => {
    const bad: [string, string][] = [
      ['http://crm.co.il/x', 'url_not_https'], ['ftp://crm.co.il', 'url_not_https'], ['javascript:alert(1)', 'url_not_https'], ['', 'url_invalid'], ['crm.co.il/hook', 'url_invalid'],
      ['https://user:pw@crm.co.il/', 'url_credentials'], ['https://crm.co.il:22/', 'url_port'], ['https://crm.co.il:80/', 'url_port'], ['https://crm.co.il:5432/', 'url_port'],
      ['https://localhost/', 'url_private'], ['https://db/', 'url_private'], ['https://api.internal/', 'url_private'], ['https://metadata.google.internal/x', 'url_private'],
      ['https://printer.local/', 'url_private'], ['https://localhost./', 'url_private'],
      ['https://127.0.0.1/', 'url_private'], ['https://127.1/', 'url_private'], ['https://2130706433/', 'url_private'], ['https://0x7f000001/', 'url_private'], ['https://0177.0.0.1/', 'url_private'],
      ['https://[::1]/', 'url_private'], ['https://[::ffff:169.254.169.254]/', 'url_private'], ['https://[fd00:ec2::254]/', 'url_private'],
      ['https://１２７.0.0.1/', 'url_private'], [`https://crm.co.il/${'a'.repeat(600)}`, 'url_too_long'],
    ];
    for (const [url, problem] of bad) { const r = checkWebhookUrl(url); assert.equal(r.ok ? 'allowed' : r.problem, problem, url); }
    for (const url of ['https://crm.co.il/hook?x=1', 'https://CRM.co.il:8443/a', 'https://8.8.8.8/', 'https://[2606:4700:4700::1111]/']) assert.equal(checkWebhookUrl(url).ok, true, url);
    const r = checkWebhookUrl(' https://Crm.co.il/a#frag ');
    assert.ok(r.ok && r.url === 'https://crm.co.il/a');
  });
});
