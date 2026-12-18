import { EventEmitter } from 'node:events'
import { expect, it } from 'vitest'
import { SessionNativeDocument } from './session-native-document'

it('binds only the loaded exact Main frame and retires navigation, Session replacement and late senders', () => {
  let retired = 0
  const frame = { url: 'file:///isolated.html' }
  const contents = Object.assign(new EventEmitter(), {
    mainFrame: frame,
    session: {},
    isDestroyed: () => false,
    getURL: () => frame.url
  })
  const window = { webContents: contents, isDestroyed: () => false }
  const document = new SessionNativeDocument(window as never, frame.url, () => {
    retired++
  })
  const event = { sender: contents, senderFrame: frame }
  expect(document.accepts(event as never)).toBe(false)
  contents.emit('did-finish-load')
  const original = document.current()
  expect(original).not.toBeNull()
  expect(document.accepts(event as never)).toBe(true)
  expect(document.accepts({ sender: contents, senderFrame: { ...frame } } as never)).toBe(false)
  contents.emit('did-start-navigation')
  expect(document.current()).toBeNull()
  contents.emit('did-finish-load')
  expect(document.current()).not.toBe(original)
  contents.session = {}
  expect(document.current()).toBeNull()
  expect(retired).toBeGreaterThan(0)
  document.dispose()
  expect(document.accepts(event as never)).toBe(false)
})
