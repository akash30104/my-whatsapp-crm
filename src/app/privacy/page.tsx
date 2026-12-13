// ============================================================
// /privacy — public privacy policy.
//
// Meta requires a reachable privacy policy URL before a WhatsApp
// app can be published, and customers who message the business
// should be able to read how their data is handled. The page is
// public on purpose: `/privacy` is not in the middleware's
// `protectedPaths`, so anonymous visitors and Meta's checker can
// load it.
//
// Plain English, no translations: a legal text should be read in
// one authoritative language. Edit the constants below to change
// the business name, contact email or effective date.
// ============================================================

import type { Metadata } from 'next';
import type { ReactNode } from 'react';

const BUSINESS_NAME = 'Best Podcast';
const CONTACT_EMAIL = 'no1podcastintamil@gmail.com';
const EFFECTIVE_DATE = '13 December 2026';

export const metadata: Metadata = {
  title: 'Privacy Policy',
  description: `How ${BUSINESS_NAME} collects, uses and protects your information.`,
  robots: { index: true, follow: true },
};

type Section = { id: string; title: string; body: ReactNode };

const sections: Section[] = [
  {
    id: 'who-we-are',
    title: 'Who we are',
    body: (
      <p>
        {BUSINESS_NAME} (&quot;we&quot;, &quot;us&quot;) uses this customer
        relationship management (CRM) system to talk with customers on WhatsApp
        and to keep track of those conversations. This policy explains what
        information we collect when you contact us, how we use it, and the
        choices you have.
      </p>
    ),
  },
  {
    id: 'what-we-collect',
    title: 'Information we collect',
    body: (
      <ul>
        <li>
          <strong>Contact details:</strong> your WhatsApp phone number and the
          profile name you have set on WhatsApp.
        </li>
        <li>
          <strong>Messages:</strong> the messages, photos, voice notes,
          documents and other files you send us, and the replies we send you.
        </li>
        <li>
          <strong>Message status:</strong> whether a message was sent, delivered
          or read, and when.
        </li>
        <li>
          <strong>Details you give us:</strong> for example your name, email
          address, order details or anything else you choose to share in a
          conversation, and notes our team adds to help serve you.
        </li>
      </ul>
    ),
  },
  {
    id: 'how-we-use',
    title: 'How we use your information',
    body: (
      <ul>
        <li>
          To reply to your questions and provide the service you asked for.
        </li>
        <li>
          To keep a history of our conversations so any team member can help
          you.
        </li>
        <li>
          To send you updates you have agreed to receive. You can stop these at
          any time by replying <strong>STOP</strong>.
        </li>
        <li>To keep our service secure and prevent misuse.</li>
        <li>To meet legal and accounting obligations.</li>
      </ul>
    ),
  },
  {
    id: 'ai',
    title: 'Automated replies',
    body: (
      <p>
        We may use an AI assistant to suggest or send replies to common
        questions. When we do, the text of the conversation is sent to the AI
        provider only to create that reply. You can ask to talk to a person at
        any time.
      </p>
    ),
  },
  {
    id: 'sharing',
    title: 'Who we share it with',
    body: (
      <>
        <p>We do not sell your information. We share it only with:</p>
        <ul>
          <li>
            <strong>Meta Platforms (WhatsApp)</strong>, which carries our
            messages. Meta&apos;s own privacy policy applies to its handling of
            WhatsApp data.
          </li>
          <li>
            <strong>Service providers</strong> who host our system and database,
            or provide the AI assistant, and who may use the data only to
            provide their service to us.
          </li>
          <li>
            <strong>Authorities</strong>, when the law requires it.
          </li>
        </ul>
      </>
    ),
  },
  {
    id: 'retention',
    title: 'How long we keep it',
    body: (
      <p>
        We keep conversations and contact details for as long as we need them to
        serve you, and for any period the law requires (for example for tax
        records). After that we delete them.
      </p>
    ),
  },
  {
    id: 'security',
    title: 'How we protect it',
    body: (
      <p>
        Access is limited to our team members who need it, each with their own
        login and role. Data is sent over encrypted connections, and access keys
        for WhatsApp are stored encrypted. No system is perfectly secure, but we
        work to protect your information and will act quickly if a problem
        occurs.
      </p>
    ),
  },
  {
    id: 'your-rights',
    title: 'Your rights',
    body: (
      <p>
        You can ask us to show you the information we hold about you, correct
        it, or delete it, and you can withdraw your consent to messages at any
        time. If you live in India, you have these rights under the Digital
        Personal Data Protection Act, 2023. To use any of them, contact us using
        the details below.
      </p>
    ),
  },
  {
    id: 'delete',
    title: 'How to delete your data',
    body: (
      <p>
        Send an email to <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>{' '}
        with the subject &quot;Delete my data&quot; and the WhatsApp number you
        used, or send us the message &quot;Delete my data&quot; on WhatsApp. We
        will delete your contact details and conversation history within 30 days
        and confirm when it is done, unless the law requires us to keep part of
        it.
      </p>
    ),
  },
  {
    id: 'children',
    title: 'Children',
    body: (
      <p>
        Our service is not meant for children under 18, and we do not knowingly
        collect their information.
      </p>
    ),
  },
  {
    id: 'changes',
    title: 'Changes to this policy',
    body: (
      <p>
        We may update this policy. The date at the top shows when it last
        changed.
      </p>
    ),
  },
  {
    id: 'contact',
    title: 'Contact us',
    body: (
      <p>
        Questions or requests about your privacy:{' '}
        <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
      </p>
    ),
  },
];

export default function PrivacyPage() {
  return (
    <main className="bg-background text-foreground min-h-dvh">
      <article className="mx-auto max-w-2xl px-5 py-12 sm:py-16">
        <header className="border-border mb-10 border-b pb-6">
          <p className="text-muted-foreground text-sm">{BUSINESS_NAME}</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight">
            Privacy Policy
          </h1>
          <p className="text-muted-foreground mt-2 text-sm">
            Effective {EFFECTIVE_DATE}
          </p>
        </header>

        <div className="space-y-8 leading-relaxed">
          {sections.map((s) => (
            <section key={s.id} id={s.id} aria-labelledby={`${s.id}-title`}>
              <h2 id={`${s.id}-title`} className="mb-2 text-lg font-semibold">
                {s.title}
              </h2>
              <div className="text-foreground/85 [&_a]:text-primary space-y-3 [&_a]:underline [&_a]:underline-offset-2 [&_li]:mt-1.5 [&_ul]:list-disc [&_ul]:pl-5">
                {s.body}
              </div>
            </section>
          ))}
        </div>
      </article>
    </main>
  );
}
