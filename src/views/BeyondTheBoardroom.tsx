'use client';

import { useState } from 'react';
import { supabase } from '../lib/supabase';

// ---- Settings -------------------------------------------------------------
// QR with the amount fixed at ₹499 (am + mam = minimum amount), generated from the ICICI Eazypay QR.
const PAYMENT_QR_SRC = '/payment-qr-499.png';
// Same payment as a link: on a phone it opens the UPI app with ₹499 already filled in.
const UPI_PAY_LINK =
  'upi://pay?pa=mswisecapinnovations.eazypay@icici&pn=MSWISECAPINNOVATIONS&tr=EZYS9885052520&am=499.00&mam=499.00&cu=INR&mc=7392&tn=BTB%20Registration';
const REGISTRATION_FEE = '₹499';
// Every registration goes to two places:
// 1. EmailJS: sends the details as an HTML table email (template_vly34on) and keeps it in
//    EmailJS → Email History. The recipient is set in the template's "To Email" field.
const EMAILJS = {
  serviceId: process.env.NEXT_PUBLIC_EMAILJS_SERVICE_ID || 'service_7rg9ixm',
  templateId: process.env.NEXT_PUBLIC_EMAILJS_TEMPLATE_ID || 'template_vly34on',
  publicKey: process.env.NEXT_PUBLIC_EMAILJS_PUBLIC_KEY || '5oeFdmh8PFUaqj2YW',
};
// Formspree is paused (kept for later): NIA "BTB-Registration" form.
// const FORMSPREE_ENDPOINT = process.env.NEXT_PUBLIC_FORMSPREE_ENDPOINT || 'https://formspree.io/f/xnpvvboz';
// 2. Supabase table btb_registrations (backup). Its trigger will send WhatsApp alerts via
//    CallMeBot once an API key is added (supabase/migrations/20261214120000_create_btb_registrations.sql).
// ---------------------------------------------------------------------------

const GOAL_OPTIONS = [
  'Finding new clients or customers',
  'Exploring partnership and collaboration opportunities',
  'Seeking mentorship or industry insights',
  'Raising brand awareness for my business',
  'Other',
];
const YEARS_OPTIONS = ['Less than 1 year', '1-3 years', '3-5 years', 'More than 5 years'];
const ACK_AGREE = 'I Understand and agree to the applicable fee';
const ACK_NOT_INTERESTED = 'I am not interested';

type Registration = {
  name: string;
  mobile: string;
  email: string;
  company: string;
  industry: string;
  interested: '' | 'Yes' | 'No';
  acknowledgement: '' | typeof ACK_AGREE | typeof ACK_NOT_INTERESTED;
  goals: string[];
  goal_other: string;
  years_operating: string;
  payment_done: boolean;
};

const emptyRegistration: Registration = {
  name: '', mobile: '', email: '', company: '', industry: '',
  interested: '', acknowledgement: '', goals: [], goal_other: '',
  years_operating: '', payment_done: false,
};

/** WhatsApp message with all form + payment details, laid out as a two-column table. */
export function buildWhatsAppMessage(r: Registration, paid: boolean) {
  const goals = r.goals.map((g) => (g === 'Other' ? `Other: ${r.goal_other.trim()}` : g)).join(', ');
  const rows: [string, string][] = [
    ['Name', r.name],
    ['Mobile', r.mobile],
    ['Email', r.email],
    ['Company', r.company],
    ['Industry', r.industry],
    ['Interested', r.interested],
    ['Fee agreed', r.acknowledgement === ACK_AGREE ? 'Yes' : 'No'],
    ['Goal', goals],
    ['Experience', r.years_operating],
    ['Amount', paid ? `${REGISTRATION_FEE} (UPI QR)` : '-'],
    ['Payment', paid ? 'Paid (confirmed by client)' : 'Not attending'],
    ['Submitted', new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })],
  ];
  const width = Math.max(...rows.map(([k]) => k.length));
  const table = rows.map(([k, v]) => `${k.padEnd(width)} | ${v.trim()}`).join('\n');
  return `*Beyond The Boardroom - New Registration*\nNetwork In Action | Guntur\n\n\`\`\`\n${table}\n\`\`\``;
}

const escapeHtml = (v: string) =>
  v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Two-column HTML table for the email: field name | answer. */
function buildEmailTable(rows: [string, string][]) {
  const cell = 'padding:10px 14px;border:1px solid #E5DED3;font-family:Arial,sans-serif;font-size:14px;vertical-align:top;';
  const body = rows
    .map(([k, v], i) =>
      `<tr style="background:${i % 2 ? '#FFFFFF' : '#FAF7F2'}">` +
      `<td style="${cell}font-weight:bold;color:#1B2A4A;width:40%;">${escapeHtml(k)}</td>` +
      `<td style="${cell}color:#111111;">${escapeHtml(v || '-')}</td></tr>`)
    .join('');
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;max-width:640px;">${body}</table>`;
}

function QuestionCard({ title, required, error, children }: { title: string; required?: boolean; error?: string; children: React.ReactNode }) {
  return (
    <fieldset className={`rounded-2xl border bg-white p-6 md:p-7 ${error ? 'border-red-400' : 'border-nia-border'}`}>
      <legend className="sr-only">{title}</legend>
      <p className="text-base font-semibold text-nia-black mb-4" aria-hidden="true">
        {title} {required && <span className="text-red-600">*</span>}
      </p>
      {children}
      {error && <p className="text-sm text-red-700 mt-3" role="alert">{error}</p>}
    </fieldset>
  );
}

export default function BeyondTheBoardroom() {
  const [r, setR] = useState<Registration>(emptyRegistration);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [step, setStep] = useState<'details' | 'payment' | 'done'>('details');
  const [paid, setPaid] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [notice, setNotice] = useState('');
  const [qrMissing, setQrMissing] = useState(false);

  const set = <K extends keyof Registration>(key: K, value: Registration[K]) => {
    setR((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: '' }));
    setNotice('');
  };

  const notInterested = r.interested === 'No' || r.acknowledgement === ACK_NOT_INTERESTED;
  const needsPayment = r.interested === 'Yes' && r.acknowledgement === ACK_AGREE;

  const toggleGoal = (goal: string) => {
    set('goals', r.goals.includes(goal) ? r.goals.filter((g) => g !== goal) : [...r.goals, goal]);
  };

  const validate = () => {
    const e: Record<string, string> = {};
    if (!r.name.trim()) e.name = 'This is a required question';
    const digits = r.mobile.replace(/\D/g, '');
    if (!r.mobile.trim()) e.mobile = 'This is a required question';
    else if (digits.length < 10 || digits.length > 12) e.mobile = 'Please enter a valid 10-digit mobile number';
    if (!r.email.trim()) e.email = 'This is a required question';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email.trim())) e.email = 'Please enter a valid email address';
    if (!r.company.trim()) e.company = 'This is a required question';
    if (!r.industry.trim()) e.industry = 'This is a required question';
    if (!r.interested) e.interested = 'This is a required question';
    if (r.interested === 'Yes' && !r.acknowledgement) e.acknowledgement = 'This is a required question';
    if (r.goals.length === 0) e.goals = 'This is a required question';
    else if (r.goals.includes('Other') && !r.goal_other.trim()) e.goals = 'Please mention your other goal';
    if (!r.years_operating) e.years_operating = 'This is a required question';
    setErrors(e);
    const first = Object.keys(e)[0];
    if (first) document.getElementById(`q-${first}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return !first;
  };

  const save = async (withPayment: boolean) => {
    setIsSubmitting(true);
    setSubmitError('');
    const record = {
      name: r.name.trim(),
      mobile: r.mobile.trim(),
      email: r.email.trim(),
      company: r.company.trim(),
      industry: r.industry.trim(),
      interested: r.interested,
      acknowledgement: r.interested === 'No' ? ACK_NOT_INTERESTED : r.acknowledgement,
      goals: r.goals,
      goal_other: r.goals.includes('Other') ? r.goal_other.trim() : null,
      years_operating: r.years_operating,
      payment_amount: withPayment ? 499 : null,
    };
    const submittedAt = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
    const goalsText = record.goals.map((g) => (g === 'Other' ? `Other: ${record.goal_other}` : g)).join(', ');
    const rows: [string, string][] = [
      ['Name', record.name],
      ['Mobile Number', record.mobile],
      ['Mail Id', record.email],
      ['Business/ Company Name', record.company],
      ['Business category / Industry', record.industry],
      ['Interested in Beyond The Boardroom', record.interested],
      ['Acknowledgement', record.acknowledgement],
      ['Primary goal', goalsText],
      ['Years in business', record.years_operating],
      ['Registration fee', withPayment ? `${REGISTRATION_FEE} via UPI QR` : 'Not applicable'],
      ['Payment status', withPayment ? 'Paid (confirmed by client) - verify in ICICI statement' : 'Not attending'],
      ['Submitted at', submittedAt],
    ];
    const subject = `Beyond The Boardroom - New Registration: ${record.name}`;

    // EmailJS: every field is sent on its own ({{name}}, {{mobile}}, ...) and also as one ready-made
    // HTML table ({{{details_table}}}) so the email template stays simple.
    const sendToEmailJS = async () => {
      const res = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          service_id: EMAILJS.serviceId,
          template_id: EMAILJS.templateId,
          user_id: EMAILJS.publicKey,
          template_params: {
            subject,
            name: record.name,
            mobile: record.mobile,
            email: record.email,
            company: record.company,
            industry: record.industry,
            interested: record.interested,
            acknowledgement: record.acknowledgement,
            goals: goalsText,
            years_operating: record.years_operating,
            registration_fee: rows[9][1],
            payment_status: rows[10][1],
            submitted_at: submittedAt,
            reply_to: record.email,
            details_table: buildEmailTable(rows),
            details_text: rows.map(([k, v]) => `${k}: ${v}`).join('\n'),
          },
        }),
      });
      if (!res.ok) throw new Error(`EmailJS ${res.status}: ${await res.text().catch(() => '')}`);
    };

    // Formspree is paused for now; kept for later.
    // const sendToFormspree = async () => {
    //   const res = await fetch(FORMSPREE_ENDPOINT, {
    //     method: 'POST',
    //     headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    //     body: JSON.stringify({ _subject: subject, ...Object.fromEntries(rows) }),
    //   });
    //   if (!res.ok) throw new Error(`Formspree ${res.status}`);
    // };

    const saveToSupabase = async () => {
      if (!supabase) throw new Error('Supabase not configured');
      const { error } = await supabase.from('btb_registrations').insert([record]);
      if (error) throw error;
    };

    try {
      const [mail, db] = await Promise.allSettled([sendToEmailJS(), saveToSupabase()]);
      if (mail.status === 'rejected') console.error('EmailJS failed:', mail.reason);
      if (db.status === 'rejected') console.error('Supabase failed:', db.reason);
      // Success as long as at least one place received the registration.
      if (mail.status === 'rejected' && db.status === 'rejected') throw new Error('Both destinations failed');
      if (withPayment) {
        setPaid(true);
        setStep('done');
      } else {
        // Not attending: no payment needed. Clear the form and go back to step 1.
        setR(emptyRegistration);
        setErrors({});
        setStep('details');
        setNotice('Thank you! Your response has been recorded.');
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch {
      setSubmitError('Something went wrong. Please try again or call +91 91213 15444.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDetails = (e: React.FormEvent) => {
    e.preventDefault();
    if (!validate()) return;
    if (needsPayment) {
      setStep('payment');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else {
      save(false);
    }
  };

  const handlePayment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!r.payment_done) {
      setErrors({ payment_done: 'Please complete the payment and tick this box' });
      return;
    }
    save(true);
  };


  const inputClass = 'w-full md:w-1/2 border-0 border-b border-nia-border bg-transparent py-2 text-base focus:outline-none focus:border-nia-orange focus:border-b-2';
  const choiceClass = 'flex items-center gap-3 py-2 cursor-pointer text-sm md:text-base';
  const tickClass = 'w-5 h-5 accent-[#E87722] cursor-pointer';

  return (
    <div className="min-h-screen bg-nia-ivory pt-32 md:pt-36 pb-20">
      <div className="nia-shell max-w-2xl space-y-4">
        {/* Header card */}
        <div className="rounded-2xl border border-nia-border bg-white overflow-hidden">
          <div className="h-2.5 bg-nia-orange" />
          <div className="p-6 md:p-8">
            <h1 className="text-3xl md:text-4xl font-bold tracking-[-0.03em] text-nia-black">Beyond The Boardroom</h1>
            <p className="text-sm font-semibold text-nia-navy mt-3">Network in action | Guntur</p>
            {step !== 'done' && (
              <p className="text-xs text-nia-gray mt-4 pt-4 border-t border-nia-border">
                Step {step === 'details' ? '1' : '2'} of {needsPayment || step === 'payment' ? '2' : '1'}
                {step === 'payment' ? ': registration fee payment' : ': your details'} · <span className="text-red-600">*</span> Indicates required question
              </p>
            )}
          </div>
        </div>

        {step === 'details' && (
          <form onSubmit={handleDetails} noValidate className="space-y-4">
            {notice && (
              <div className="rounded-2xl border border-green-300 bg-green-50 p-4 text-sm text-green-800 flex items-start justify-between gap-4" role="status">
                <span>{notice}</span>
                <button type="button" onClick={() => setNotice('')} aria-label="Dismiss" className="text-green-800/70 hover:text-green-900">✕</button>
              </div>
            )}
            <div id="q-name"><QuestionCard title="Name" required error={errors.name}>
              <input aria-label="Name" value={r.name} onChange={(e) => set('name', e.target.value)} placeholder="Your answer" autoComplete="name" className={inputClass} />
            </QuestionCard></div>

            <div id="q-mobile"><QuestionCard title="Mobile Number" required error={errors.mobile}>
              <input aria-label="Mobile Number" type="tel" inputMode="numeric" value={r.mobile} onChange={(e) => set('mobile', e.target.value)} placeholder="Your answer" autoComplete="tel" className={inputClass} />
            </QuestionCard></div>

            <div id="q-email"><QuestionCard title="Mail Id" required error={errors.email}>
              <input aria-label="Mail Id" type="email" value={r.email} onChange={(e) => set('email', e.target.value)} placeholder="Your answer" autoComplete="email" className={inputClass} />
            </QuestionCard></div>

            <div id="q-company"><QuestionCard title="Business/ Company Name" required error={errors.company}>
              <input aria-label="Business/ Company Name" value={r.company} onChange={(e) => set('company', e.target.value)} placeholder="Your answer" autoComplete="organization" className={inputClass} />
            </QuestionCard></div>

            <div id="q-industry"><QuestionCard title="Business category / Industry" required error={errors.industry}>
              <input aria-label="Business category / Industry" value={r.industry} onChange={(e) => set('industry', e.target.value)} placeholder="Your answer" className={inputClass} />
            </QuestionCard></div>

            <div id="q-interested"><QuestionCard title="Are you interested in participating in the Beyond The Boardroom Program?" required error={errors.interested}>
              {(['Yes', 'No'] as const).map((opt) => (
                <label key={opt} className={choiceClass}>
                  <input type="radio" name="interested" className={tickClass} checked={r.interested === opt}
                    onChange={() => { set('interested', opt); if (opt === 'No') set('acknowledgement', ''); }} />
                  {opt}
                </label>
              ))}
            </QuestionCard></div>

            {r.interested !== 'No' && (
              <>
                <div className="rounded-2xl border border-nia-border bg-white p-6 md:p-7">
                  <p className="text-base font-bold text-nia-black mb-2">Registration Fee Information</p>
                  <p className="text-sm text-nia-gray leading-relaxed">
                    Please be informed that a Registration fee of <strong className="text-nia-black">{REGISTRATION_FEE} per person</strong> is applicable for attending the Beyond The Boardroom Program.
                  </p>
                  <p className="text-sm text-nia-gray leading-relaxed mt-3">
                    The fee is applicable to all visitors attending the event. Further Program-related details will be communicated accordingly.
                  </p>
                </div>

                <div id="q-acknowledgement"><QuestionCard title="Acknowledgement" required={r.interested === 'Yes'} error={errors.acknowledgement}>
                  {[ACK_AGREE, ACK_NOT_INTERESTED].map((opt) => (
                    <label key={opt} className={choiceClass}>
                      <input type="checkbox" className={tickClass} checked={r.acknowledgement === opt}
                        onChange={(e) => set('acknowledgement', e.target.checked ? (opt as Registration['acknowledgement']) : '')} />
                      {opt}
                    </label>
                  ))}
                </QuestionCard></div>
              </>
            )}

            <div id="q-goals"><QuestionCard title="What is your primary goal for joining the Beyond The Boardroom networking program?" required error={errors.goals}>
              {GOAL_OPTIONS.map((opt) => (
                <label key={opt} className={choiceClass}>
                  <input type="checkbox" className={tickClass} checked={r.goals.includes(opt)} onChange={() => toggleGoal(opt)} />
                  {opt}
                </label>
              ))}
              {r.goals.includes('Other') && (
                <input aria-label="Other goal" autoFocus value={r.goal_other} onChange={(e) => set('goal_other', e.target.value)}
                  placeholder="Please mention your goal" className={`${inputClass} ml-8 mt-1 !w-[calc(100%-2rem)] md:!w-2/3`} />
              )}
            </QuestionCard></div>

            <div id="q-years_operating"><QuestionCard title="How many years has your business been operating?" required error={errors.years_operating}>
              {YEARS_OPTIONS.map((opt) => (
                <label key={opt} className={choiceClass}>
                  <input type="radio" name="years_operating" className={tickClass} checked={r.years_operating === opt} onChange={() => set('years_operating', opt)} />
                  {opt}
                </label>
              ))}
            </QuestionCard></div>

            {submitError && <p className="text-sm text-red-700" role="alert">{submitError}</p>}
            <button type="submit" disabled={isSubmitting} className="nia-btn w-full">
              {isSubmitting ? 'Submitting...' : needsPayment ? `Proceed to Payment (${REGISTRATION_FEE})` : 'Submit'}
            </button>
            {notInterested && (
              <p className="text-xs text-center text-nia-gray">No payment is needed since you are not attending. We&apos;ll keep you posted on future programs.</p>
            )}
          </form>
        )}

        {step === 'payment' && (
          <form onSubmit={handlePayment} noValidate className="rounded-2xl border border-nia-border bg-white p-6 md:p-8 space-y-6">
            <div className="text-center">
              <p className="nia-eyebrow mb-2">Registration fee</p>
              <h2 className="text-2xl md:text-3xl font-bold text-nia-black">Scan &amp; pay {REGISTRATION_FEE}</h2>
              <p className="text-sm text-nia-gray mt-2">Use any UPI app: GPay, PhonePe, Paytm or your bank app.</p>
              <p className="inline-block mt-3 rounded-full bg-nia-orange/10 text-nia-rust text-sm font-semibold px-4 py-1.5">
                Amount fixed: {REGISTRATION_FEE}. Please pay the full {REGISTRATION_FEE} only.
              </p>
            </div>
            <div className="flex justify-center">
              {qrMissing ? (
                <div className="w-64 h-64 rounded-xl border-2 border-dashed border-nia-border flex items-center justify-center text-sm text-nia-gray text-center p-4">
                  Payment QR unavailable. Please call +91 91213 15444.
                </div>
              ) : (
                <div className="text-center">
                  <img src={PAYMENT_QR_SRC} alt={`UPI QR code to pay ${REGISTRATION_FEE}`} onError={() => setQrMissing(true)} className="w-full max-w-xs h-auto rounded-xl border border-nia-border mx-auto" />
                  <p className="text-xs text-nia-gray mt-2">Paying to: MSWISECAPINNOVATIONS (ICICI)</p>
                </div>
              )}
            </div>
            <a href={UPI_PAY_LINK} className="nia-btn w-full md:hidden">
              Pay {REGISTRATION_FEE} with UPI app
            </a>
            <div id="q-payment_done">
              <label className="flex items-start gap-3 cursor-pointer text-sm md:text-base">
                <input type="checkbox" className="w-5 h-5 mt-0.5 accent-[#E87722] cursor-pointer" checked={r.payment_done}
                  onChange={(e) => set('payment_done', e.target.checked)} />
                <span>I have completed the full payment of {REGISTRATION_FEE} <span className="text-red-600">*</span></span>
              </label>
              {errors.payment_done && <p className="text-sm text-red-700 mt-2" role="alert">{errors.payment_done}</p>}
            </div>
            {submitError && <p className="text-sm text-red-700" role="alert">{submitError}</p>}
            <div className="flex flex-col-reverse md:flex-row gap-3">
              <button type="button" onClick={() => setStep('details')} className="nia-btn md:w-1/3 !bg-white !text-nia-black border border-nia-border">Back</button>
              <button type="submit" disabled={isSubmitting} className="nia-btn flex-1">{isSubmitting ? 'Submitting...' : 'Submit Registration'}</button>
            </div>
          </form>
        )}

        {step === 'done' && (
          <div className="rounded-2xl border border-nia-border bg-white p-6 md:p-8 text-center space-y-4" role="status">
            <h2 className="text-2xl md:text-3xl font-bold text-nia-black">
              {paid ? 'Thank you! Your registration is received.' : 'Thank you for your response.'}
            </h2>
            <p className="text-sm text-nia-gray leading-relaxed">
              {paid
                ? 'Our team has received your registration and will verify your payment. Program details will be shared with you soon.'
                : 'Your response has been recorded.'}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
