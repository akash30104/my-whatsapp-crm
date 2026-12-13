/**
 * Is this customer message only a greeting ("hi", "Hello sir", "hai",
 * "Good morning", "vanakkam 🙏")? A greeting restarts the AI in a chat
 * that was handed off, paused or assigned (owner's choice: every "hi"
 * gets an AI reply).
 */
const GREETINGS = new Set([
  'hi', 'hii', 'hiii', 'hiiii', 'hai', 'haii', 'hey', 'heyy', 'hello', 'helo', 'hlo', 'hloo',
  'vanakkam', 'vanakam', 'namaste', 'namaskar', 'gm', 'morning', 'afternoon', 'evening',
])
/** Words allowed next to a greeting ("hi sir", "good morning all"). */
const FILLERS = new Set([
  'good', 'sir', 'madam', 'mam', 'maam', 'bro', 'anna', 'there', 'team', 'all', 'everyone', 'dear', 'ji',
])

export function isGreeting(text: string | null | undefined): boolean {
  if (!text) return false
  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
  if (words.length === 0 || words.length > 4) return false
  return (
    words.every((w) => GREETINGS.has(w) || FILLERS.has(w)) &&
    words.some((w) => GREETINGS.has(w))
  )
}
