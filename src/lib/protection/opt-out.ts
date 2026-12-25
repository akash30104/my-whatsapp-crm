/**
 * Does this customer message ask us to stop (or start) promotional
 * messages? English, Tamil script and Tanglish. The WHOLE message must be
 * a request, so "can I cancel my order?" or "bus stop enga?" never
 * unsubscribes anyone by accident.
 */

const OPT_OUT = new Set([
  // English
  'stop', 'stop all', 'stop it', 'stop messages', 'stop message', 'stop messaging', 'stop messaging me',
  'stop sending', 'stop sending messages', 'stop sending me messages', 'unsubscribe', 'unsubscribe me',
  'opt out', 'optout', 'remove me', 'remove my number', 'delete my number', 'cancel', 'not interested',
  'im not interested', 'i am not interested', 'no more messages', 'dont message me', 'do not message me',
  'dont send', 'dont send messages', 'dont send message', 'dont text me', 'do not contact me', 'dont contact me',
  // Tanglish
  'vendam', 'vendaam', 'venda', 'message vendam', 'msg vendam', 'enaku vendam', 'enakku vendam',
  'message pannadhinga', 'message pannathinga', 'msg pannadhinga', 'msg pannathinga', 'message pannatheenga',
  'message anupadhinga', 'message anupathinga', 'msg anupadhinga', 'msg anupathinga', 'anupadhinga',
  'anupathinga', 'anuppadhinga', 'anuppathinga', 'message anuppadhinga', 'message anuppathinga',
  'interest illa', 'interest illai', 'enaku interest illa', 'enakku interest illai', 'niruthu', 'niruthunga',
  'number remove pannunga', 'en number remove pannunga',
  // Tamil
  'வேண்டாம்', 'எனக்கு வேண்டாம்', 'மெசேஜ் வேண்டாம்', 'நிறுத்து', 'நிறுத்தவும்', 'நிறுத்துங்கள்', 'நிறுத்துங்க',
  'அனுப்பாதீர்கள்', 'அனுப்பாதீங்க', 'அனுப்ப வேண்டாம்', 'மெசேஜ் அனுப்பாதீங்க', 'மெசேஜ் அனுப்ப வேண்டாம்',
  'விருப்பம் இல்லை', 'எனக்கு விருப்பம் இல்லை', 'ஆர்வம் இல்லை',
])
// Not listed on purpose: "venum"/"venam" mean "I want it".

const OPT_IN = new Set(['start', 'subscribe', 'subscribe me', 'unstop', 'opt in', 'optin'])

/** Polite words around a request: "please stop", "stop sir", "vendam anna". */
const POLITE = new Set([
  'please', 'pls', 'plz', 'plse', 'sir', 'madam', 'mam', 'maam', 'bro', 'anna', 'akka', 'ji', 'thanks', 'ok', 'okay', 'hi', 'hello',
  'ப்ளீஸ்', 'சார்', 'தயவுசெய்து',
])

function normalize(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/['’`]/g, '')
    // \p{M}: Tamil vowel signs are marks and must be kept.
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w && !POLITE.has(w))
    .join(' ')
}

export function subscriptionIntent(text: string | null | undefined): 'opt_out' | 'opt_in' | null {
  if (!text || text.length > 200) return null
  const clean = normalize(text)
  if (OPT_OUT.has(clean)) return 'opt_out'
  if (OPT_IN.has(clean)) return 'opt_in'
  return null
}
