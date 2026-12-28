import { assert, test } from 'test:runner'
import {
  ack_message,
  acknowledge_frame,
  connect,
  create_peer,
  disconnect,
  frame_message,
  outstanding_of,
  paint_ack_message,
  pending_of,
  receive_message,
  reconnect,
  send_frame,
  send_message,
  subscribe,
  subscribed_windows,
  subscription_of,
  unsubscribe,
} from '../src/mesh/peer.js'
import {
  frame,
  MESSAGE_TYPES,
  paint_ack,
  ping,
  pong,
  subscribe as subscribe_message,
  window_ack,
} from '../src/mesh/protocol.js'

const WINDOW = 'desktop-a/1/0x400001'
const OTHER = 'desktop-a/1/0x400002'

const fake_transport = () => {
  const sent = []
  return {
    sent,
    transport: {
      send: (message) => {
        sent.push(message)
        return null
      },
    },
  }
}

const make_frame = (serial, window = WINDOW) =>
  frame({
    window,
    serial,
    width: 1,
    height: 1,
    rects: [{ x: 0, y: 0, w: 1, h: 1 }],
    payload: new Uint8Array(4).fill(serial),
  })

await test('a peer starts connected with zero sequence and independent state', () => {
  const fake = fake_transport()
  const peer = create_peer({ id: 'laptop', transport: fake.transport, allow_input: true })
  assert.equal(peer.id, 'laptop')
  assert.equal(peer.connected, true)
  assert.equal(peer.sequence, 0)
  assert.equal(peer.allowInput, true)
  assert.equal(peer.allowClipboard, false)
  assert.deepEqual(subscribed_windows(peer), [])
})

await test('subscribe and unsubscribe emit sequenced messages and update state', () => {
  const fake = fake_transport()
  const peer = create_peer({ id: 'laptop', transport: fake.transport })
  const sub = subscribe(peer, WINDOW, { clipboard: true })
  assert.ok(sub.ok)
  assert.equal(sub.sequence, 0)
  assert.equal(sub.message.type, MESSAGE_TYPES.SUBSCRIBE)
  assert.equal(sub.message.sequence, 0)
  assert.deepEqual(sub.message.metadata, { window: WINDOW, mode: 'mirror', clipboard: true })
  assert.equal(peer.sequence, 1)
  assert.deepEqual(subscribed_windows(peer), [WINDOW])
  assert.equal(subscription_of(peer, WINDOW).clipboard, true)
  assert.equal(fake.sent.length, 1)

  const removed = unsubscribe(peer, WINDOW)
  assert.ok(removed.ok)
  assert.equal(removed.sequence, 1)
  assert.equal(removed.message.type, MESSAGE_TYPES.UNSUBSCRIBE)
  assert.equal(subscription_of(peer, WINDOW), null)
  assert.deepEqual(subscribed_windows(peer), [])
  const missing = unsubscribe(peer, WINDOW)
  assert.equal(missing.ok, false)
  assert.equal(peer.sequence, 2)
  assert.equal(subscribe(peer, 'bad', {}).ok, false)
})

await test('one frame per window is outstanding and newer damage is coalesced', () => {
  const fake = fake_transport()
  const peer = create_peer({ id: 'laptop', transport: fake.transport })
  subscribe(peer, WINDOW)
  assert.equal(send_frame(peer, make_frame(1, OTHER)).ok, false)
  const first = send_frame(peer, make_frame(1))
  assert.ok(first.ok)
  assert.equal(first.sent, true)
  assert.equal(first.sequence, 1)
  assert.equal(outstanding_of(peer, WINDOW).serial, 1)
  assert.equal(pending_of(peer, WINDOW), null)
  const second = send_frame(peer, make_frame(2))
  assert.ok(second.ok)
  assert.equal(second.sent, false)
  assert.equal(second.coalesced, true)
  assert.equal(pending_of(peer, WINDOW).metadata.serial, 2)
  const third = send_frame(peer, make_frame(3))
  assert.ok(third.ok)
  assert.equal(third.sent, false)
  assert.equal(pending_of(peer, WINDOW).metadata.serial, 3)
  assert.equal(fake.sent.length, 2)
})

await test('matching ack releases the outstanding frame and sends the coalesced one', () => {
  const fake = fake_transport()
  const peer = create_peer({ id: 'laptop', transport: fake.transport })
  subscribe(peer, WINDOW)
  send_frame(peer, make_frame(1))
  send_frame(peer, make_frame(2))
  send_frame(peer, make_frame(3))
  const stale = acknowledge_frame(peer, { window: WINDOW, serial: 2 })
  assert.equal(stale.ok, false)
  assert.ok(stale.errors[0].includes('stale ack'))
  assert.equal(outstanding_of(peer, WINDOW).serial, 1)
  const acked = acknowledge_frame(peer, { window: WINDOW, serial: 1 })
  assert.ok(acked.ok)
  assert.equal(acked.released, true)
  assert.equal(acked.sent, true)
  assert.equal(acked.serial, 3)
  assert.equal(acked.sequence, 2)
  assert.equal(outstanding_of(peer, WINDOW).serial, 3)
  assert.equal(pending_of(peer, WINDOW), null)
  assert.equal(subscription_of(peer, WINDOW).lastAckSerial, 1)
  assert.equal(fake.sent.length, 3)
  assert.equal(fake.sent[2].metadata.serial, 3)
  const final_ack = acknowledge_frame(peer, { window: WINDOW, serial: 3 })
  assert.ok(final_ack.ok)
  assert.equal(final_ack.sent, false)
  assert.equal(outstanding_of(peer, WINDOW), null)
  const extra = acknowledge_frame(peer, { window: WINDOW, serial: 3 })
  assert.equal(extra.ok, false)
  assert.ok(extra.errors[0].includes('no outstanding frame'))
  assert.equal(acknowledge_frame(peer, {}).ok, false)
})

await test('receive_message routes window and paint acks and answers pings', () => {
  const fake = fake_transport()
  const peer = create_peer({ id: 'laptop', transport: fake.transport })
  subscribe(peer, WINDOW)
  send_frame(peer, make_frame(1))
  const acked = receive_message(peer, window_ack({ window: WINDOW, serial: 1 }))
  assert.ok(acked.ok)
  assert.equal(outstanding_of(peer, WINDOW), null)
  send_frame(peer, make_frame(2))
  const painted = receive_message(peer, paint_ack({ window: WINDOW, serial: 2 }))
  assert.ok(painted.ok)
  assert.equal(outstanding_of(peer, WINDOW), null)
  const ponged = receive_message(peer, ping({ id: 7 }))
  assert.ok(ponged.ok)
  assert.equal(ponged.message.type, MESSAGE_TYPES.PONG)
  assert.deepEqual(ponged.message.metadata, { id: 7 })
  const unhandled = receive_message(peer, pong({ id: 7 }))
  assert.equal(unhandled.ok, false)
  assert.equal(receive_message(peer, { type: 999, metadata: {} }).ok, false)
  assert.deepEqual(fake.sent[fake.sent.length - 1].metadata, { id: 7 })
})

await test('multiple peers keep independent subscriptions, sequences and backpressure', () => {
  const one = fake_transport()
  const two = fake_transport()
  const peer_one = create_peer({ id: 'laptop', transport: one.transport })
  const peer_two = create_peer({ id: 'tablet', transport: two.transport })
  subscribe(peer_one, WINDOW)
  subscribe(peer_two, WINDOW)
  send_frame(peer_one, make_frame(1))
  assert.equal(one.sent.length, 2)
  assert.equal(two.sent.length, 1)
  assert.equal(outstanding_of(peer_one, WINDOW).serial, 1)
  assert.equal(outstanding_of(peer_two, WINDOW), null)
  const sent = send_frame(peer_two, make_frame(1))
  assert.ok(sent.ok)
  assert.equal(sent.sent, true)
  assert.equal(sent.sequence, 1)
  assert.equal(one.sent[1].sequence, 1)
  assert.equal(two.sent[1].sequence, 1)
  assert.equal(peer_one.sequence, 2)
  assert.equal(peer_two.sequence, 2)
})

await test('disconnect clears backpressure and reconnect resets subscriptions and sequence', () => {
  const fake = fake_transport()
  const peer = create_peer({ id: 'laptop', transport: fake.transport })
  subscribe(peer, WINDOW)
  send_frame(peer, make_frame(1))
  send_frame(peer, make_frame(2))
  assert.equal(outstanding_of(peer, WINDOW).serial, 1)
  assert.equal(pending_of(peer, WINDOW).metadata.serial, 2)
  disconnect(peer)
  assert.equal(peer.connected, false)
  assert.equal(outstanding_of(peer, WINDOW), null)
  assert.equal(pending_of(peer, WINDOW), null)
  assert.equal(send_frame(peer, make_frame(3)).ok, false)
  assert.equal(subscribe(peer, OTHER).ok, false)
  assert.equal(receive_message(peer, ping()).ok, false)
  connect(peer)
  assert.equal(peer.connected, true)
  assert.equal(peer.sequence, 2)
  assert.deepEqual(subscribed_windows(peer), [WINDOW])
  reconnect(peer)
  assert.equal(peer.connected, true)
  assert.equal(peer.sequence, 0)
  assert.deepEqual(subscribed_windows(peer), [])
  assert.equal(peer.lastError, null)
  const resubscribed = subscribe(peer, WINDOW)
  assert.ok(resubscribed.ok)
  assert.equal(resubscribed.sequence, 0)
  const sent = send_frame(peer, make_frame(1))
  assert.ok(sent.ok)
  assert.equal(sent.sequence, 1)
})

await test('transport failures roll back the sequence and are reported as values', () => {
  const sent = []
  const transport = {
    send: (message) => {
      sent.push(message)
      return new Error('closed')
    },
  }
  const peer = create_peer({ id: 'laptop', transport })
  const failed = subscribe(peer, WINDOW)
  assert.equal(failed.ok, false)
  assert.ok(failed.errors[0].includes('closed'))
  assert.equal(peer.sequence, 0)
  assert.equal(peer.lastError, 'closed')
  assert.deepEqual(subscribed_windows(peer), [])
  const no_transport = create_peer({ id: 'plain' })
  assert.equal(send_message(no_transport, ping()).ok, false)
  assert.equal(send_message(no_transport, { type: 999, metadata: {} }).ok, false)
  const good = create_peer({ id: 'good', transport: fake_transport().transport })
  good.sequence = 0xffffffff
  const wrap = send_message(good, ping({ id: 1 }))
  assert.ok(wrap.ok)
  assert.equal(wrap.sequence, 0xffffffff)
  assert.equal(good.sequence, 0)
  const next = send_message(good, ping({ id: 2 }))
  assert.equal(next.sequence, 0)
  assert.equal(good.sequence, 1)
})

await test('peer helpers build valid ack and frame messages', () => {
  assert.equal(ack_message(WINDOW, 3).type, MESSAGE_TYPES.WINDOW_ACK)
  assert.equal(paint_ack_message(WINDOW, 4).type, MESSAGE_TYPES.PAINT_ACK)
  const built = frame_message({
    window: WINDOW,
    serial: 1,
    width: 1,
    height: 1,
    rects: [{ x: 0, y: 0, w: 1, h: 1 }],
    payload: new Uint8Array(4),
  })
  assert.equal(built.type, MESSAGE_TYPES.FRAME)
  const peer = create_peer({ id: 'p', transport: fake_transport().transport })
  assert.equal(send_message(peer, subscribe_message({ window: WINDOW })).ok, true)
  assert.equal(send_message(peer, make_frame(1)).ok, true)
})
