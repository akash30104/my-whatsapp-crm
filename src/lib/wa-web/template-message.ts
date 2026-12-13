import type { MessageTemplate } from '@/types'
import { renderTemplateBody, templateHeaderMediaUrl } from '@/lib/whatsapp/template-body'

/**
 * Templates on a QR-linked number.
 *
 * A linked number (normal or Business WhatsApp app, via wa-gateway) has
 * no Meta template system, so a template is sent as the ordinary message
 * it describes: header + body + footer as text (variables filled in),
 * a media header as the photo / video / document with that text as its
 * caption, and link / call buttons written out as lines. Quick-reply and
 * copy-code buttons have no plain-message form and are left out.
 */

export type LinkedTemplateMessage = {
  messageType: 'text' | 'image' | 'video' | 'document'
  text: string
  mediaUrl?: string
}

function headerParams(templateMessageParams?: unknown): string[] {
  if (!templateMessageParams || typeof templateMessageParams !== 'object') return []
  const header = (templateMessageParams as { header?: unknown }).header
  return Array.isArray(header) ? header.filter((v): v is string => typeof v === 'string') : []
}

export function linkedTemplateMessage(
  row: MessageTemplate,
  bodyParams: string[],
  templateMessageParams?: unknown,
): LinkedTemplateMessage {
  const parts: string[] = []
  if (row.header_type === 'text' && row.header_content?.trim()) {
    parts.push(`*${renderTemplateBody(row.header_content.trim(), headerParams(templateMessageParams))}*`)
  }
  parts.push(renderTemplateBody(row.body_text ?? '', bodyParams).trim())
  if (row.footer_text?.trim()) parts.push(`_${row.footer_text.trim()}_`)

  const buttonLines = (row.buttons ?? [])
    .map((b) => {
      if (b.type === 'URL' && b.url) return `🔗 ${b.text}: ${b.url}`
      if (b.type === 'PHONE_NUMBER' && b.phone_number) return `📞 ${b.text}: ${b.phone_number}`
      return null
    })
    .filter((l): l is string => Boolean(l))
  if (buttonLines.length) parts.push(buttonLines.join('\n'))

  const text = parts.filter(Boolean).join('\n\n')
  const media = row.header_type && row.header_type !== 'text' ? templateHeaderMediaUrl(row, templateMessageParams) : null
  if (media && (row.header_type === 'image' || row.header_type === 'video' || row.header_type === 'document')) {
    return { messageType: row.header_type, text, mediaUrl: media }
  }
  return { messageType: 'text', text }
}

/** Saved for linked numbers only: never sent to Meta, ready to use at once. */
export const LOCAL_TEMPLATE_PREFIX = 'local-'

export function isLocalTemplate(metaTemplateId: string | null | undefined): boolean {
  return typeof metaTemplateId === 'string' && metaTemplateId.startsWith(LOCAL_TEMPLATE_PREFIX)
}
