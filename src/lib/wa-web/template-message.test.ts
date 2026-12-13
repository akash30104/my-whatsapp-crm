import { describe, expect, it } from 'vitest'
import type { MessageTemplate } from '@/types'
import { isLocalTemplate, linkedTemplateMessage } from './template-message'

const base: MessageTemplate = {
  id: 't1',
  user_id: 'u1',
  name: 'order_ready',
  category: 'Utility',
  body_text: 'Hi {{1}}, your order {{2}} is ready.',
  created_at: '2026-12-13T00:00:00Z',
}

describe('linkedTemplateMessage', () => {
  it('fills the body variables', () => {
    expect(linkedTemplateMessage(base, ['Priya', '#42'])).toEqual({
      messageType: 'text',
      text: 'Hi Priya, your order #42 is ready.',
    })
  })

  it('adds header, footer and link / call buttons, skips quick replies', () => {
    const row: MessageTemplate = {
      ...base,
      header_type: 'text',
      header_content: 'Order {{1}}',
      footer_text: 'Thank you',
      buttons: [
        { type: 'URL', text: 'Track', url: 'https://example.com/t' },
        { type: 'PHONE_NUMBER', text: 'Call us', phone_number: '+919800000000' },
        { type: 'QUICK_REPLY', text: 'OK' },
      ],
    }
    const out = linkedTemplateMessage(row, ['Priya', '#42'], { header: ['#42'] })
    expect(out.messageType).toBe('text')
    expect(out.text).toBe(
      '*Order #42*\n\nHi Priya, your order #42 is ready.\n\n_Thank you_\n\n🔗 Track: https://example.com/t\n📞 Call us: +919800000000',
    )
  })

  it('sends a photo header as an image with the text as caption', () => {
    const row: MessageTemplate = { ...base, header_type: 'image', header_media_url: 'https://cdn.example.com/a.jpg' }
    expect(linkedTemplateMessage(row, ['A', 'B'])).toEqual({
      messageType: 'image',
      text: 'Hi A, your order B is ready.',
      mediaUrl: 'https://cdn.example.com/a.jpg',
    })
  })

  it('falls back to text when a media header has no file', () => {
    const row: MessageTemplate = { ...base, header_type: 'video' }
    expect(linkedTemplateMessage(row, ['A', 'B']).messageType).toBe('text')
  })
})

describe('isLocalTemplate', () => {
  it('spots linked-only templates', () => {
    expect(isLocalTemplate('local-123')).toBe(true)
    expect(isLocalTemplate('1234567890')).toBe(false)
    expect(isLocalTemplate(null)).toBe(false)
  })
})
