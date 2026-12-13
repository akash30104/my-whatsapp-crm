import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  bearerMatches,
  chatKind,
  isValidSessionId,
  mapAckStatus,
  phoneFromPnJid,
  phoneToJid,
  readableContent,
  sign,
  toIso,
} from './protocol.ts'

test('session ids must be UUIDs (they are folder names)', () => {
  assert.equal(isValidSessionId('6ca7894b-e164-4252-b26d-b66a0e387985'), true)
  assert.equal(isValidSessionId('../etc'), false)
  assert.equal(isValidSessionId('6CA7894B-E164-4252-B26D-B66A0E387985'), false)
})

test('jids', () => {
  assert.equal(phoneToJid('+91 86104 38677'), '918610438677@s.whatsapp.net')
  assert.equal(phoneFromPnJid('918610438677@s.whatsapp.net'), '918610438677')
  assert.equal(phoneFromPnJid('918610438677:12@s.whatsapp.net'), '918610438677')
  assert.equal(phoneFromPnJid('12345@lid'), null)
  assert.equal(chatKind('918610438677@s.whatsapp.net'), 'user_pn')
  assert.equal(chatKind('12345@lid'), 'user_lid')
  assert.equal(chatKind('1203630@g.us'), 'ignored')
  assert.equal(chatKind('status@broadcast'), 'ignored')
  assert.equal(chatKind('123@newsletter'), 'ignored')
})

test('readable content', () => {
  assert.deepEqual(readableContent({ conversation: 'Hi' }), { text: 'Hi', type: 'text' })
  assert.deepEqual(readableContent({ extendedTextMessage: { text: 'Hello' } }), { text: 'Hello', type: 'text' })
  assert.deepEqual(readableContent({ imageMessage: { caption: 'Bill' } }), { text: 'Bill', type: 'image' })
  assert.deepEqual(readableContent({ audioMessage: {} }), { text: '[voice note]', type: 'audio' })
  assert.deepEqual(
    readableContent({ ephemeralMessage: { message: { conversation: 'secret' } } }),
    { text: 'secret', type: 'text' },
  )
  assert.deepEqual(
    readableContent({ documentWithCaptionMessage: { message: { documentMessage: { fileName: 'quote.pdf' } } } }),
    { text: '[document] quote.pdf', type: 'document' },
  )
  assert.equal(readableContent({ reactionMessage: { text: '👍' } }), null)
  assert.equal(readableContent({ protocolMessage: { type: 0 } }), null)
  assert.equal(readableContent(null), null)
})

test('ack status mapping', () => {
  assert.equal(mapAckStatus(2), 'sent')
  assert.equal(mapAckStatus(3), 'delivered')
  assert.equal(mapAckStatus(4), 'read')
  assert.equal(mapAckStatus(5), 'read')
  assert.equal(mapAckStatus(0), 'failed')
  assert.equal(mapAckStatus(1), null)
})

test('signing and bearer check', () => {
  assert.match(sign('k', 'body'), /^sha256=[0-9a-f]{64}$/)
  assert.equal(bearerMatches('Bearer abc', 'abc'), true)
  assert.equal(bearerMatches('Bearer abd', 'abc'), false)
  assert.equal(bearerMatches(undefined, 'abc'), false)
  assert.equal(bearerMatches('Bearer ', ''), false)
})

test('timestamps', () => {
  assert.equal(toIso(1739321024), '2025-02-12T00:43:44.000Z')
  assert.equal(toIso('1739321024'), '2025-02-12T00:43:44.000Z')
  assert.equal(toIso({ toNumber: () => 1739321024 }), '2025-02-12T00:43:44.000Z')
})
