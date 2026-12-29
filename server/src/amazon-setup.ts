/** Prepares the Amazon account for Laiby: `node src/amazon-setup.ts`. Safe to run again; it only adds what is missing.
    Run it once before the site is up, for the DNS records, and once after, to connect the notices. See deploy/README.md. */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { zoneFile, type Line } from '../../app/src/data/domain.ts'
import { ask, AwsError, bucketOf, form, INBOX, SET, ses, storeOf, topicOf, type Account } from './aws.ts'
import { identity, linesOf, takeIn, wake } from './amazon.ts'
import { settings } from './config.ts'

const is = (e: unknown, ...kinds: string[]) => e instanceof AwsError && kinds.includes(e.kind)
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** A permission that was written a moment ago may take a little while to count. */
async function patient<T>(f: () => Promise<T>, wait = 5000): Promise<T> { for (let i = 0; ; i++) try { return await f() } catch (e) { if (i > 5 || !is(e, 'InvalidS3Configuration', 'InvalidSnsTopic', 'InvalidSnsTopicException', 'BadRequestException')) throw e; await pause(wait) } }

export async function prepare(a: Account, o: { domain: string; base: string; wait?: number }, say: (s: string) => void): Promise<Line[]> {
  const topic = topicOf(a), bucket = bucketOf(a), only = { StringEquals: { 'AWS:SourceAccount': a.account } }, by = { Service: 'ses.amazonaws.com' }
  const who = /<Account>(\d+)/.exec(await form(a, 'sts', { Action: 'GetCallerIdentity' }))?.[1]
  if (who !== a.account) throw new Error('AMAZON_ACCOUNT is not the account of this key')

  await form(a, 'sns', { Action: 'CreateTopic', Name: 'laiby-mail' })
  await form(a, 'sns', { Action: 'SetTopicAttributes', TopicArn: topic, AttributeName: 'SignatureVersion', AttributeValue: '2' })
  // Only Amazon's mail service, and only for this account, may speak on the topic.
  await form(a, 'sns', { Action: 'SetTopicAttributes', TopicArn: topic, AttributeName: 'Policy', AttributeValue: JSON.stringify({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: by, Action: 'sns:Publish', Resource: topic, Condition: only }] }) })
  // Reports of returned mail are not repeated by themselves. An hour, the most Amazon allows, covers a restart or a short fault.
  try { await form(a, 'sns', { Action: 'SetTopicAttributes', TopicArn: topic, AttributeName: 'DeliveryPolicy', AttributeValue: JSON.stringify({ http: { defaultHealthyRetryPolicy: { minDelayTarget: 20, maxDelayTarget: 240, numRetries: 14, numNoDelayRetries: 0, numMinDelayRetries: 0, numMaxDelayRetries: 8, backoffFunction: 'exponential' }, disableSubscriptionOverrides: false } }) }) } catch (e) { say(`Longer waiting for the server was not accepted: ${(e as Error).message}`) }
  say('Notices: ready')

  const put = (query: string, body: string, type = 'application/xml') => ask(a, 's3', { method: 'PUT', url: storeOf(a) + query, headers: { 'content-type': type, 'content-md5': createHash('md5').update(body).digest('base64') }, body })
  try { await put('', a.region === 'us-east-1' ? '' : `<CreateBucketConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><LocationConstraint>${a.region}</LocationConstraint></CreateBucketConfiguration>`) } catch (e) { if (!is(e, 'BucketAlreadyOwnedByYou')) throw e }
  await put('?publicAccessBlock', '<PublicAccessBlockConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><BlockPublicAcls>true</BlockPublicAcls><IgnorePublicAcls>true</IgnorePublicAcls><BlockPublicPolicy>true</BlockPublicPolicy><RestrictPublicBuckets>true</RestrictPublicBuckets></PublicAccessBlockConfiguration>')
  await put('?policy', JSON.stringify({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: by, Action: 's3:PutObject', Resource: `arn:aws:s3:::${bucket}/${INBOX}*`, Condition: only }] }), 'application/json')
  // Laiby deletes a mail once it has read it. What is left over goes by itself.
  await put('?lifecycle', '<LifecycleConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Rule><ID>leftovers</ID><Filter><Prefix></Prefix></Filter><Status>Enabled</Status><Expiration><Days>14</Days></Expiration></Rule></LifecycleConfiguration>')
  say('Store for arriving mail: ready')

  try { await ses(a, 'POST', 'configuration-sets', { ConfigurationSetName: SET }) } catch (e) { if (!is(e, 'AlreadyExistsException')) throw e }
  // Whatever report is lost, Amazon itself never mails again to an address that does not exist or complained.
  await ses(a, 'PUT', `configuration-sets/${SET}/suppression-options`, { SuppressedReasons: ['BOUNCE', 'COMPLAINT'] })
  // No opens and no clicks: following them would pass every link through Amazon, and a filter blocks that.
  const events = { Enabled: true, MatchingEventTypes: ['SEND', 'REJECT', 'BOUNCE', 'COMPLAINT', 'DELIVERY'], SnsDestination: { TopicArn: topic } }, path = `configuration-sets/${SET}/event-destinations`
  await patient(async () => { try { await ses(a, 'POST', path, { EventDestinationName: 'reports', EventDestination: events }) } catch (e) { if (!is(e, 'AlreadyExistsException')) throw e; await ses(a, 'PUT', path + '/reports', { EventDestination: events }) } }, o.wait)
  say('Delivery reports: ready')

  const had = await wake(a, o.domain, await identity(a, o.domain)), mine = 'bounce.' + o.domain
  if (had.ConfigurationSetName !== SET) await ses(a, 'PUT', `identities/${o.domain}/configuration-set`, { ConfigurationSetName: SET })
  if (!had.MailFromAttributes?.MailFromDomain) await ses(a, 'PUT', `identities/${o.domain}/mail-from`, { MailFromDomain: mine, BehaviorOnMxFailure: 'USE_DEFAULT_VALUE' })
  const id = await ses(a, 'GET', 'identities/' + o.domain), back = id.MailFromAttributes?.MailFromDomain ?? mine, ok = id.MailFromAttributes?.MailFromDomainStatus === 'SUCCESS'
  const lines: Line[] = [...linesOf(o.domain, id, a.region, { mx: false, dkim: [] }), { type: 'MX', name: back, value: `feedback-smtp.${a.region}.amazonses.com`, priority: 10, ok }, { type: 'TXT', name: back, value: 'v=spf1 include:amazonses.com ~all', ok }]
  say(`Domain ${o.domain}: ${id.VerifiedForSendingStatus ? 'verified' : 'waiting for its DNS records'}`)

  // An account has one active list of rules. Where there is one, Laiby adds its own rule, for its own domains, and touches nothing else.
  await patient(() => takeIn(a, o.domain, true), o.wait)
  say('Arriving mail: ready')

  const up = await fetch(o.base + '/health', { signal: AbortSignal.timeout(8000) }).then((r) => r.ok, () => false)
  if (up) { await form(a, 'sns', { Action: 'Subscribe', TopicArn: topic, Protocol: 'https', Endpoint: o.base + '/hooks/amazon', ReturnSubscriptionArn: 'true' }); say(`Connected to ${o.base}. The server's log says "Amazon is now connected" within a minute`) }
  else say(`${o.base} does not answer yet. Run this once more when the site is up, or no mail will reach it`)
  const quota = await ses(a, 'GET', 'account')
  say(quota.ProductionAccessEnabled ? `Amazon allows ${quota.SendQuota?.Max24HourSend} mails a day` : 'This region is still in the sandbox: ask Amazon for production access')
  return lines
}

if (import.meta.main) {
  if (existsSync('.env')) process.loadEnvFile('.env')
  try {
    const s = settings(process.env)
    if (!s.amazon) throw new Error('AMAZON_KEY_ID, AMAZON_SECRET and AMAZON_ACCOUNT are needed')
    const lines = await prepare(s.amazon, { domain: s.domain, base: s.base }, (t) => console.log(t)), todo = lines.filter((l) => !l.ok)
    console.log(`\nDNS records for ${s.domain}. In Cloudflare: DNS > Records > Import and Export, all "DNS only". Skip any that are already there:\n\n${zoneFile(todo)}`)
  } catch (e) { console.error((e as Error).message); process.exit(1) }
}
