import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Gear, X, CircleNotch, BellRinging, SignOut } from '@phosphor-icons/react';
import { useEscapeKey, useFocusTrap } from '../hooks';
import { Button, Card, IconButton, TextField, ToggleGroup } from './ui';
import { api } from '../lib/api';
import { PrivacyContent, SupportContent } from '../legal/LegalContent';

const dateLabel = (value) => new Date(value).toLocaleDateString('nb-NO');

const pushStatusLabel = (permission) => (
    permission === 'granted' ? 'Pushvarsler aktivert'
        : permission === 'denied' ? 'Varsler blokkert'
            : permission === 'unsupported' ? 'Varsler ikke støttet'
                : 'Varsler ikke aktivert'
);

const ACCOUNT_TABS = [
    { value: 'support', label: 'Hjelp og konto' },
    { value: 'privacy', label: 'Personvern' },
];

// onLogout: «Logg ut» lives here (one tap from the gear) so the header row never crowds at 320px / closed Duo.
export default function AccountMenu({ user, onLogout, notificationPermission = 'unsupported', onEnableNotifications, isPushEnabled = false, pushBusy = false, onToggleNotifications, iconOnly = false }) {
    const [open, setOpen] = useState(false);
    const [tab, setTab] = useState('support');
    const [deleting, setDeleting] = useState(false);
    const [pending, setPending] = useState(null);
    const [password, setPassword] = useState('');
    const [email, setEmail] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const close = () => { if (!busy) { setOpen(false); setDeleting(false); setPassword(''); setError(''); } };
    const focusRef = useFocusTrap(open);
    useEscapeKey(close, open);

    useEffect(() => {
        if (!open || !user) return;
        let active = true;
        api.getDeletionRequest().then(result => {
            if (!active) return;
            if (result.authError) throw new Error('Logg inn på nytt for å administrere kontoen.');
            setPending(result.data);
            setEmail(result.data?.contactEmail || '');
        }).catch(err => { if (active) setError(err.message); });
        return () => { active = false; };
    }, [open, user?.id]);

    const submit = async (event) => {
        event.preventDefault();
        setBusy(true);
        setError('');
        try {
            const result = await api.requestAccountDeletion(password, email);
            if (result.authError) throw new Error('Logg inn på nytt for å sende forespørselen.');
            if (!result.data?.requestedAt) throw new Error('Forespørselen ble ikke bekreftet. Prøv igjen.');
            setPending(result.data);
            setPassword('');
            setDeleting(false);
        } catch (err) {
            setError(err.message || 'Kunne ikke sende forespørselen.');
        } finally {
            setBusy(false);
        }
    };

    const showIconTrigger = Boolean(user || iconOnly);

    return <>
        {showIconTrigger ? (
            <IconButton
                onClick={() => { setTab('support'); setOpen(true); }}
                aria-label="Konto, hjelp og personvern"
                className="shrink-0"
            >
                <Gear size={20} />
            </IconButton>
        ) : (
            <button
                type="button"
                onClick={() => { setTab('support'); setOpen(true); }}
                className="min-h-11 px-3 text-sm text-ink-muted underline underline-offset-4 transition-colors [@media(hover:hover)_and_(pointer:fine)]:hover:text-ink"
            >
                Hjelp og personvern
            </button>
        )}
        {open && createPortal(
            <div className="modal-backdrop fixed inset-0 z-[150] flex items-center justify-center bg-ink/60 backdrop-blur-sm animate-fade-in" onClick={close}>
                <Card ref={focusRef} role="dialog" aria-modal="true" aria-labelledby="account-menu-title"
                    className="modal-scroll-panel w-full max-w-xl p-5 sm:p-6 animate-scale-in" onClick={e => e.stopPropagation()}>
                    <div className="mb-4 flex items-center justify-between gap-3">
                        <h2 id="account-menu-title" className="font-display text-xl text-ink">{tab === 'privacy' ? 'Personvern' : user ? 'Konto og hjelp' : 'Hjelp og kontakt'}</h2>
                        <IconButton disabled={busy} onClick={close} aria-label="Lukk">
                            <X size={20} />
                        </IconButton>
                    </div>
                    <nav aria-label="Konto og informasjon" className="mb-6">
                        <ToggleGroup options={ACCOUNT_TABS} value={tab} onChange={setTab} />
                    </nav>
                    {tab === 'privacy' ? <PrivacyContent /> : <>
                        {user && onLogout && (
                            <Button variant="secondary" className="mb-6 w-full" disabled={busy} aria-label="Logg ut" data-testid="account-logout" onClick={() => { setOpen(false); onLogout(); }}>
                                <SignOut size={18} aria-hidden="true" /> Logg ut
                            </Button>
                        )}
                        <SupportContent />
                        {user?.role === 'coach' && <section className="mt-6 border-t border-surface-200 pt-5" aria-labelledby="push-status-title">
                            <h3 id="push-status-title" className="font-semibold text-ink">Varsler</h3>
                            <div className="mt-2 flex flex-wrap items-center justify-between gap-3 text-sm text-ink-muted">
                                <p className="flex items-center gap-2" role="status">
                                    <BellRinging size={16} className="shrink-0" aria-hidden="true" />
                                    <span>{pushStatusLabel(notificationPermission)}</span>
                                </p>
                                {(notificationPermission === 'default' || notificationPermission === 'prompt') && onEnableNotifications && (
                                    <Button variant="secondary" size="sm" onClick={onEnableNotifications}>Slå på</Button>
                                )}
                            </div>
                        </section>}
                        {user?.role === 'athlete' && !user?.is_archived && <section className="mt-6 border-t border-surface-200 pt-5" aria-labelledby="push-status-title">
                            <h3 id="push-status-title" className="font-semibold text-ink">Varsler</h3>
                            <p className="mt-1 text-sm text-ink-muted">Få beskjed når coachen oppdaterer planen din.</p>
                            {notificationPermission === 'denied' ? (
                                <div className="mt-3 space-y-1 text-sm text-ink-muted" role="status">
                                    <p className="flex items-center gap-2 font-medium text-ink">
                                        <BellRinging size={16} className="shrink-0" aria-hidden="true" />
                                        <span>Varsler blokkert</span>
                                    </p>
                                    <p>Tillat varsler for JNM Coaching i innstillingene på telefonen.</p>
                                </div>
                            ) : notificationPermission === 'unsupported' ? (
                                <p className="mt-3 flex items-center gap-2 text-sm text-ink-muted" role="status">
                                    <BellRinging size={16} className="shrink-0" aria-hidden="true" />
                                    <span>Varsler ikke støttet</span>
                                </p>
                            ) : (
                                <div className="mt-3 flex items-center justify-between gap-3">
                                    <span id="athlete-push-switch-label" className="text-sm font-medium text-ink" role="status">
                                        {isPushEnabled ? 'Varsler er på' : 'Varsler er av'}
                                    </span>
                                    <button
                                        type="button"
                                        role="switch"
                                        aria-checked={isPushEnabled}
                                        aria-labelledby="athlete-push-switch-label"
                                        disabled={pushBusy}
                                        onClick={() => onToggleNotifications?.(!isPushEnabled)}
                                        className="relative inline-flex min-h-11 min-w-11 shrink-0 touch-manipulation select-none items-center justify-center rounded-full px-1 transition-transform duration-100 ease-out active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 disabled:opacity-50"
                                    >
                                        <span className={`flex h-7 w-12 items-center rounded-full p-0.5 transition-colors duration-200 ${isPushEnabled ? 'bg-ink' : 'bg-surface-300'}`}>
                                            <span className={`h-6 w-6 rounded-full bg-white shadow-sm transition-transform duration-200 ${isPushEnabled ? 'translate-x-5' : 'translate-x-0'}`} />
                                        </span>
                                    </button>
                                </div>
                            )}
                        </section>}
                        {user && <section className="mt-6 border-t border-surface-200 pt-5">
                            <h3 className="font-semibold text-ink">Slett konto og personopplysninger</h3>
                            {pending ? <div className="mt-3 space-y-2 text-sm text-ink-muted" role="status">
                                <p>Forespørselen din er mottatt {dateLabel(pending.requestedAt)}. Vi behandler den innen {dateLabel(pending.dueAt)}.</p>
                                <p>{pending.contactEmail ? `Bekreftelse sendes til ${pending.contactEmail}.` : 'Coachen bekrefter slettingen via kontaktkanalen dere bruker.'}</p>
                                <p>Kontoen er tilgjengelig frem til slettingen er fullført. Kontakt oss hvis du vil trekke forespørselen.</p>
                            </div> : <>
                                <p className="mt-2 text-sm text-ink-muted">Be om å få kontoen, planene, ukesrapportene og bildene dine slettet. Vi fullfører slettingen manuelt innen 30 dager og bekrefter når den er utført.</p>
                                {!deleting ? <Button variant="danger" className="mt-4" onClick={() => { setDeleting(true); setError(''); }}>Be om kontosletting</Button> : <form className="mt-4 space-y-4" onSubmit={submit}>
                                    <p className="text-sm text-ink-muted">Når slettingen er fullført, mister du tilgangen og historikken kan ikke gjenopprettes i appen. Bekreft med passordet ditt.</p>
                                    <TextField id="deletion-password" type="password" label="Nåværende passord" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required disabled={busy} />
                                    <TextField id="deletion-email" type="email" label="E-post for bekreftelse (valgfritt)" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} disabled={busy} />
                                    <p className="text-xs text-ink-muted">Uten e-post bekrefter coachen slettingen via kontaktkanalen dere bruker.</p>
                                    <div className="flex gap-3"><Button variant="secondary" disabled={busy} onClick={() => { setDeleting(false); setPassword(''); }}>Avbryt</Button><Button variant="danger" type="submit" disabled={busy || !password}>{busy ? <CircleNotch size={18} className="animate-spin" /> : 'Send sletteforespørsel'}</Button></div>
                                </form>}
                            </>}
                        </section>}
                    </>}
                    {error && <p role="alert" className="mt-4 text-sm text-error">{error}</p>}
                </Card>
            </div>, document.body
        )}
    </>;
}
