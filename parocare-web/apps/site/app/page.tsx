import { buttonVariants } from '@parocare/ui';
import {
  CalendarDays,
  ClipboardCheck,
  FileSpreadsheet,
  ShieldCheck,
  Smartphone,
  UserRoundSearch,
} from 'lucide-react';
import type { ReactNode } from 'react';

import { DemoForm } from '../src/demo-form';
import { AGENCY_APP_URL } from '../src/links';

// Copy follows the Phase 1 founder requirements. It awaits founder review before launch.

const FEATURES: { icon: ReactNode; title: string; body: string }[] = [
  {
    icon: <CalendarDays aria-hidden className="size-5" />,
    title: 'Scheduling that checks itself',
    body: 'Daily and weekly schedules, recurring visits and open shifts. Double bookings, unavailability, missing credentials and client exclusions are caught before a visit is published.',
  },
  {
    icon: <UserRoundSearch aria-hidden className="size-5" />,
    title: 'Replacements without the phone tree',
    body: 'When a caregiver calls off, Parocare finds the affected visits, suggests eligible caregivers in plain language and shows the effect on their week. Uncovered visits stay escalated until someone confirms.',
  },
  {
    icon: <Smartphone aria-hidden className="size-5" />,
    title: 'A caregiver view on any phone',
    body: 'Caregivers see their schedule and need-to-know instructions, accept offers, request time off and clock in and out from a mobile browser. No app to install, and no location tracking.',
  },
  {
    icon: <ClipboardCheck aria-hidden className="size-5" />,
    title: 'Verified visits',
    body: 'Scheduled and actual times are both kept. Short visits, early departures and missing clock-outs are flagged for review, and every correction keeps its history.',
  },
  {
    icon: <FileSpreadsheet aria-hidden className="size-5" />,
    title: 'Timesheets and invoice drafts',
    body: 'Approved visits flow into timesheets, contractor payable summaries and client invoice drafts, so nobody re-totals the same visits in a spreadsheet.',
  },
  {
    icon: <ShieldCheck aria-hidden className="size-5" />,
    title: 'Built for your agency’s data',
    body: 'Each agency’s records are kept separate and visible only to the people who need them. Significant changes are logged, and your data is never used to train models or for advertising.',
  },
];

function Section({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <section id={id} className="mx-auto w-full max-w-5xl px-6 py-14">
      {children}
    </section>
  );
}

export default function Home() {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-6 py-4">
          <span className="text-lg font-semibold">Parocare</span>
          <nav aria-label="Site" className="flex items-center gap-2">
            <a href="#demo" className={buttonVariants({ variant: 'ghost', size: 'small' })}>
              Request a demo
            </a>
            <a
              href={`${AGENCY_APP_URL}/login`}
              className={buttonVariants({ variant: 'outline', size: 'small' })}
            >
              Sign in
            </a>
          </nav>
        </div>
      </header>

      <main>
        <Section>
          <p className="text-sm font-medium text-muted-foreground">
            For private-pay home-care agencies in British Columbia
          </p>
          <h1 className="mt-3 max-w-3xl text-4xl font-semibold tracking-tight">
            Run scheduling, replacements, visits and invoice drafts in one place, not in
            spreadsheets.
          </h1>
          <p className="mt-4 max-w-2xl text-lg text-muted-foreground">
            Parocare is web software for agencies that schedule roughly 10 to 60 caregivers. It
            keeps your schedule valid, helps you cover call-offs and turns verified visits into
            timesheets and client invoice drafts.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <a href="#demo" className={buttonVariants()}>
              Request a demo
            </a>
            <a href={`${AGENCY_APP_URL}/login`} className={buttonVariants({ variant: 'outline' })}>
              Sign in to your agency
            </a>
          </div>
        </Section>

        <div className="border-y border-border bg-muted">
          <Section>
            <h2 className="text-2xl font-semibold">What Parocare does</h2>
            <ul className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {FEATURES.map((feature) => (
                <li key={feature.title} className="rounded-lg border border-border bg-card p-5">
                  <div className="flex items-center gap-2 text-primary">
                    {feature.icon}
                    <h3 className="font-semibold text-foreground">{feature.title}</h3>
                  </div>
                  <p className="mt-2 text-sm text-muted-foreground">{feature.body}</p>
                </li>
              ))}
            </ul>
          </Section>
        </div>

        <Section id="demo">
          <div className="grid gap-10 md:grid-cols-[1fr_1.4fr]">
            <div>
              <h2 className="text-2xl font-semibold">See it with your own schedule</h2>
              <p className="mt-3 text-muted-foreground">
                Tell us a little about your agency. We will set up a walkthrough and show how your
                existing client and caregiver lists can be imported.
              </p>
            </div>
            <DemoForm />
          </div>
        </Section>
      </main>

      <footer className="border-t border-border">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2 px-6 py-6 text-sm text-muted-foreground">
          <span>© {new Date().getFullYear()} Parocare</span>
          <a href={`${AGENCY_APP_URL}/login`} className="underline">
            Agency sign-in
          </a>
        </div>
      </footer>
    </div>
  );
}
