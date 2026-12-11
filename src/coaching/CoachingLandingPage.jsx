import React, { useEffect, useRef, useState } from 'react';
import { InstagramLogo, CircleNotch } from '@phosphor-icons/react';

const pillars = [
    {
        title: 'Trening',
        description: 'En plan rundt nivået ditt, målet ditt og tiden du har.',
    },
    {
        title: 'Kosthold',
        description: 'Tydelige rammer for hverdagen, uten rigide regler.',
    },
    {
        title: 'Oppfølging',
        description: 'Konkrete tilbakemeldinger og justeringer underveis.',
    },
];

// Fader inn elementer merket med data-reveal når de kommer inn i bildet.
// Uten JS, IntersectionObserver eller ved redusert bevegelse vises alt med en gang.
const useReveal = () => {
    const rootRef = useRef(null);

    useEffect(() => {
        const root = rootRef.current;
        if (!root || !('IntersectionObserver' in window)) return undefined;
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;

        const elements = [...root.querySelectorAll('[data-reveal]')];
        const reveal = (element) => {
            element.classList.add('is-visible');
            observer.unobserve(element);
        };

        const observer = new IntersectionObserver((entries) => {
            entries.forEach((entry) => {
                if (!entry.isIntersecting) return;
                // Vis også elementer over, i tilfelle man har hoppet forbi dem (f.eks. via «Søk nå»).
                elements.slice(0, elements.indexOf(entry.target) + 1).forEach(reveal);
            });
        }, { rootMargin: '0px 0px -10% 0px' });

        elements.forEach((element) => observer.observe(element));
        root.setAttribute('data-reveal-ready', '');

        return () => observer.disconnect();
    }, []);

    return rootRef;
};

// Skjul snarveien når søknaden eller hovedknappen allerede er synlig.
const useVisible = () => {
    const ctaRef = useRef(null);
    const [visible, setVisible] = useState(true);

    useEffect(() => {
        const cta = ctaRef.current;
        if (!cta || !('IntersectionObserver' in window)) return undefined;

        const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
        observer.observe(cta);
        return () => observer.disconnect();
    }, []);

    return [ctaRef, visible];
};

const encodeForm = (formData) => new URLSearchParams(formData).toString();

const ButtonIcon = () => (
    <svg viewBox="0 0 512 512" className="coaching-button-icon" aria-hidden="true" focusable="false">
        <path d="M307 34.8c-11.5 5.1-19 16.6-19 29.2v64H176C78.8 128 0 206.8 0 304C0 417.3 81.5 467.9 100.2 478.1c2.5 1.4 5.3 1.9 8.1 1.9c10.9 0 19.7-8.9 19.7-19.7c0-7.5-4.3-14.4-9.8-19.5C108.8 431.9 96 414.4 96 384c0-53 43-96 96-96h96v64c0 12.6 7.4 24.1 19 29.2s25 3 34.4-5.4l160-144c6.7-6.1 10.6-14.7 10.6-23.8s-3.8-17.7-10.6-23.8l-160-144c-9.4-8.5-22.9-10.6-34.4-5.4z" />
    </svg>
);

const ApplicationForm = () => {
    const [status, setStatus] = useState('idle');
    const [error, setError] = useState('');

    const handleSubmit = async (event) => {
        event.preventDefault();
        setStatus('submitting');
        setError('');

        const form = event.currentTarget;
        const formData = Object.fromEntries(new FormData(form).entries());

        try {
            const response = await fetch('/', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: encodeForm(formData),
            });

            if (!response.ok) throw new Error('Submission failed');
            form.reset();
            setStatus('success');
        } catch {
            setError('Noe gikk galt. Prøv igjen om litt.');
            setStatus('error');
        }
    };

    if (status === 'success') {
        return (
            <div className="flex min-h-[360px] flex-col justify-center border-t border-black/10 py-16" role="status">
                <h3 className="text-3xl font-display text-ink sm:text-4xl">Søknaden er sendt</h3>
                <p className="mt-5 max-w-md text-lg leading-8 text-ink-muted">
                    Du hører fra JNM Coaching når søknaden er lest.
                </p>
            </div>
        );
    }

    return (
            <form
                name="coaching-application"
                method="POST"
                onSubmit={handleSubmit}
                className="lg:border-t lg:border-black/10 lg:pt-12"
            >
                <input type="hidden" name="form-name" value="coaching-application" />
                <p className="hidden">
                    <label>Ikke fyll ut dette feltet: <input name="bot-field" /></label>
                </p>

                <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2">
                    <div>
                        <label htmlFor="name" className="coaching-label">Navn</label>
                        <input id="name" name="name" type="text" autoComplete="name" required className="coaching-field" />
                    </div>
                    <div>
                        <label htmlFor="email" className="coaching-label">E-post</label>
                        <input id="email" name="email" type="email" autoComplete="email" required className="coaching-field" />
                    </div>
                    <div>
                        <label htmlFor="phone" className="coaching-label">Telefon <span>valgfritt</span></label>
                        <input id="phone" name="phone" type="tel" autoComplete="tel" className="coaching-field" />
                    </div>
                    <div>
                        <label htmlFor="instagram" className="coaching-label">Instagram <span>valgfritt</span></label>
                        <input id="instagram" name="instagram" type="text" autoComplete="off" className="coaching-field" />
                    </div>
                    <div className="sm:col-span-2">
                        <label htmlFor="goal" className="coaching-label">Hva ønsker du å oppnå?</label>
                        <textarea id="goal" name="goal" required rows="3" className="coaching-field resize-y" />
                    </div>
                    <div className="sm:col-span-2">
                        <label htmlFor="why-now" className="coaching-label">Hvorfor nå?</label>
                        <textarea id="why-now" name="why-now" required rows="3" className="coaching-field resize-y" />
                    </div>
                </div>

                {error && <p className="mt-5 text-sm text-error" role="alert">{error}</p>}

                <button
                    type="submit"
                    disabled={status === 'submitting'}
                    className="coaching-button mt-8 w-full sm:w-auto"
                >
                    {status === 'submitting' ? (
                        <><CircleNotch className="animate-spin" size={18} aria-hidden="true" /> Sender</>
                    ) : <><ButtonIcon /> Send søknad</>}
                </button>
            </form>
    );
};

const CoachingLandingPage = () => {
    const rootRef = useReveal();
    const [heroCtaRef, heroCtaVisible] = useVisible();
    const [applicationRef, applicationVisible] = useVisible();
    const hideShortcut = heroCtaVisible || applicationVisible;

    return (
    <div ref={rootRef} className="coaching-page min-h-screen overflow-x-clip bg-white text-ink">
        <header className="coaching-header sticky top-0 z-40">
            <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-5 sm:px-8 lg:px-12">
                <a
                    href="/"
                    className="inline-flex items-center gap-2.5 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black focus-visible:ring-offset-4"
                    aria-label="JNM Coaching, til toppen"
                >
                    <img src="/jnm-coaching-logo.svg" alt="" className="h-8 w-8 rounded-lg" />
                    <span className="text-sm font-semibold tracking-[-0.02em]">JNM<span className="hidden min-[390px]:inline"> Coaching</span></span>
                </a>
                <nav className="flex items-center gap-2 sm:gap-3" aria-label="Hovedmeny">
                    {/* "Søk nå" sits left of "Logg inn" so login stays at the edge while the CTA is hidden. */}
                    <a
                        href="#soknad"
                        className="coaching-button coaching-header-cta"
                        data-hidden={hideShortcut || undefined}
                        aria-hidden={hideShortcut || undefined}
                        tabIndex={hideShortcut ? -1 : undefined}
                    >
                        <ButtonIcon /> Søk nå
                    </a>
                    <a href="/app/" className="coaching-login-link">Logg inn</a>
                </nav>
            </div>
        </header>

        <main>
            <section className="coaching-hero">
                <div className="mx-auto grid w-full max-w-7xl items-center gap-12 px-5 py-20 sm:px-8 sm:py-28 lg:grid-cols-[1.1fr_0.9fr] lg:gap-16 lg:px-12 lg:py-32">
                    <div data-reveal className="max-w-4xl">
                        <h1 className="coaching-title text-5xl font-display leading-[1.02] sm:text-6xl lg:text-7xl">
                            En plan du kan følge
                        </h1>
                        <p className="mt-6 max-w-2xl text-lg leading-8 text-black/60 sm:text-xl">
                            Personlig coaching for trening og kosthold, med oppfølging underveis.
                        </p>
                        <a ref={heroCtaRef} href="#soknad" className="coaching-button mt-8"><ButtonIcon /> Søk om coaching</a>
                    </div>
                    <figure data-reveal style={{ '--reveal-delay': '120ms' }} className="coaching-hero-photo">
                        <img
                            src="/images/coach-gym.jpg"
                            width="965"
                            height="904"
                            alt="Coachen bak JNM Coaching på trening i gymmen"
                            fetchPriority="high"
                            decoding="async"
                        />
                    </figure>
                </div>
            </section>

            <section id="opplegget" className="scroll-mt-20 bg-surface-50 py-20 sm:py-28">
                <div className="mx-auto max-w-7xl px-5 sm:px-8 lg:px-12">
                    <h2 data-reveal className="text-3xl font-display sm:text-4xl">
                        Hva du får
                    </h2>

                    <div className="mt-10 grid border-t border-black/15 sm:mt-12 md:grid-cols-3">
                        {pillars.map(({ title, description }, index) => (
                            <article key={title} data-reveal style={{ '--reveal-delay': `${index * 80}ms` }} className="coaching-pillar border-b border-black/15 py-8 md:border-b-0 md:border-l md:py-10 md:px-8 md:first:border-l-0 md:first:pl-0 md:last:pr-0">
                                <h3 className="text-xl font-semibold tracking-[-0.02em]">{title}</h3>
                                <p className="mt-4 max-w-sm text-base leading-7 text-black/60">{description}</p>
                            </article>
                        ))}
                    </div>
                </div>
            </section>

            <section ref={applicationRef} id="soknad" className="scroll-mt-16 bg-white py-10 sm:py-16 lg:py-28">
                <div className="mx-auto grid max-w-7xl gap-7 px-5 sm:px-8 lg:grid-cols-[0.8fr_1.2fr] lg:gap-24 lg:px-12">
                    <div data-reveal className="lg:flex lg:flex-col">
                        <h2 className="max-w-lg text-3xl font-display sm:text-4xl">
                            Klar for å starte?
                        </h2>
                        <p className="mt-3 max-w-md text-base leading-7 text-ink-muted lg:mt-6 lg:text-lg">
                            Fortell litt om målet ditt, så tar jeg kontakt. Søknaden er uforpliktende.
                        </p>
                        <figure className="coaching-side-photo mt-10 hidden lg:block">
                            <img
                                src="/images/barbell-belt.jpg"
                                width="750"
                                height="1000"
                                alt="Vektstang med skiver og løftebelte på gulvet i gymmen"
                                loading="lazy"
                                decoding="async"
                            />
                        </figure>
                    </div>
                    <div data-reveal style={{ '--reveal-delay': '80ms' }}>
                        <ApplicationForm />
                    </div>
                </div>
            </section>
        </main>

        <footer className="border-t border-black/10 bg-white">
            <div className="mx-auto flex max-w-7xl flex-col gap-6 px-5 py-10 text-sm sm:flex-row sm:items-start sm:justify-between sm:px-8 lg:px-12">
                <div className="flex flex-col gap-2">
                    <span className="font-semibold text-ink">JNM Coaching</span>
                    <span className="text-black/50">© {new Date().getFullYear()} JNM Coaching</span>
                </div>
                <nav aria-label="Alle sider" className="grid grid-cols-2 gap-x-10 gap-y-1 sm:grid-cols-[auto_auto]">
                    <a href="#soknad" className="coaching-footer-link">Søk om coaching</a>
                    <a href="/app/" className="coaching-footer-link">Logg inn</a>
                    <a href="/oppstart/" className="coaching-footer-link">Kundeoppstart</a>
                    <a href="/support/" className="coaching-footer-link">Hjelp og kontakt</a>
                    <a
                        href="https://www.instagram.com/jnm.coaching/"
                        target="_blank"
                        rel="noreferrer"
                        className="coaching-footer-link"
                        aria-label="JNM Coaching på Instagram (åpnes i ny fane)"
                    >
                        <InstagramLogo size={15} aria-hidden="true" /> Instagram
                    </a>
                    <a href="/personvern/" className="coaching-footer-link">Personvern</a>
                </nav>
            </div>
        </footer>
    </div>
    );
};

export default CoachingLandingPage;
