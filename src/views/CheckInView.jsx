import ImageViewerLoading from '../components/ImageViewerLoading';
import React, { useState, useCallback, useMemo, useEffect, useLayoutEffect, useRef } from 'react';
import { Check, Camera, X, Trash, CircleNotch, Scales, Pulse, WarningCircle, FloppyDisk, PencilSimple, CaretDown, Plus } from '@phosphor-icons/react';
import { Card, Button, EmptyState, IconButton, InputLabel, SegmentedControl, SessionStepper, TextArea } from '../components/ui';
import ReportMetrics from '../components/ReportMetrics';
import { getReportTone } from '../lib/reportStatus';
import { useToast } from '../components/Toast';
import { useConfirm } from '../components/ConfirmDialog';
import { api } from '../lib/api';
import { formatDateNO, formatWeight, formatWeightDelta, getThumbnail, todayLocalISODate } from '../lib/formatters';
import { OPTIONS_1_TO_10, INITIAL_FORM_DATA } from '../lib/config';
import { haptic } from '../lib/haptic';
import { useRegisterRailBack } from '../lib/railBack';
import { useShellRail } from '../hooks';
import WaveReveal from '../components/WaveReveal';
import { keepInPlace, stickyHeaderBottom } from '../lib/wave';
import { getSubmissionKey, clearSubmissionKey } from '../lib/submissionKey';

const ImageModal = React.lazy(() => import('../components/ImageModal'));

const REPORT_BATCH_SIZE = 20;

const getMonday = (value = new Date()) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    date.setHours(0, 0, 0, 0);
    const day = date.getDay();
    date.setDate(date.getDate() + (day === 0 ? -6 : 1 - day));
    return date;
};

const parseEntryDate = (entry) => {
    if (!entry) return null;
    if (entry.timestamp) {
        const fromTimestamp = new Date(entry.timestamp);
        if (!Number.isNaN(fromTimestamp.getTime())) return fromTimestamp;
    }
    if (entry.date) {
        const raw = String(entry.date);
        const fromDate = new Date(raw.length === 10 ? `${raw}T12:00:00` : raw);
        if (!Number.isNaN(fromDate.getTime())) return fromDate;
    }
    return null;
};

const isSameWeek = (a, b = new Date()) => {
    const left = getMonday(a);
    const right = getMonday(b);
    return Boolean(left && right && left.getTime() === right.getTime());
};

const formatWeekRange = (fromDate = new Date()) => {
    const start = getMonday(fromDate);
    if (!start) return '';
    const end = new Date(start);
    end.setDate(start.getDate() + 6);
    const startLabel = start.toLocaleDateString('no-NO', { day: 'numeric', month: 'short' });
    const endLabel = end.toLocaleDateString('no-NO', { day: 'numeric', month: 'short' });
    return `${startLabel} – ${endLabel}`;
};

const getPlanWeek = (startDate, totalWeeks = 12) => {
    if (!startDate) return null;
    const start = new Date(startDate);
    if (Number.isNaN(start.getTime())) return null;
    const days = Math.floor((Date.now() - start.getTime()) / (1000 * 60 * 60 * 24));
    if (days < 0) return 1;
    return Math.min(Math.floor(days / 7) + 1, totalWeeks || 12);
};

const getEntryImages = (entry) => {
    let imageArray = [];
    if (entry?.images) {
        if (typeof entry.images === 'string') {
            try {
                imageArray = JSON.parse(entry.images);
            } catch (e) {
                imageArray = [];
            }
        } else if (Array.isArray(entry.images)) {
            imageArray = entry.images;
        }
    } else if (entry?.image) {
        imageArray = [entry.image];
    }
    return imageArray.filter(img => img && typeof img === 'string' && img.trim() !== '');
};

const WeightDelta = ({ current, previous, className = '' }) => {
    const delta = formatWeightDelta(current, previous);
    if (!delta) return null;
    const toneClass = delta.tone === 'neutral' ? 'text-ink-muted' : 'text-ink';
    return <span className={`tabular-nums ${toneClass} ${className}`}>{delta.text}</span>;
};

const CheckinFields = ({
    values,
    onField,
    lastWeight,
    stepGoal,
    weightError,
    weightInputRef,
    showImages = true,
    images = [],
    onPickImages,
    onRemoveImage,
    isUploading = false,
    onOpenImage
}) => (
    <div className="checkin-fields space-y-5">
        <div>
            <label htmlFor="checkin-weight" className="block text-sm font-medium text-ink-muted mb-2">Vekt (kg)</label>
            <div className="relative">
                <Scales className="absolute left-4 top-1/2 -translate-y-1/2 text-ink-muted" size={18} />
                <input
                    id="checkin-weight"
                    ref={weightInputRef}
                    type="number"
                    inputMode="decimal"
                    step="0.1"
                    min="20"
                    max="500"
                    required
                    aria-invalid={!!weightError}
                    aria-describedby={weightError ? 'weight-error' : undefined}
                    value={values.weight}
                    onChange={(event) => onField('weight', event.target.value)}
                    className={`w-full pl-12 pr-4 py-3.5 bg-surface-50 border rounded-xl outline-none focus:ring-2 focus:ring-accent focus:border-accent text-base font-medium placeholder-ink-faint ${weightError ? 'border-error/40' : 'border-surface-200'}`}
                    placeholder="f.eks. 83,5"
                />
            </div>
            {weightError ? (
                <p id="weight-error" role="alert" className="text-error text-xs mt-1.5">{weightError}</p>
            ) : lastWeight != null && (
                <p className="text-xs text-ink-muted mt-1.5">
                    Forrige: {formatWeight(lastWeight)} kg
                    {values.weight && (
                        <>
                            {' · '}
                            <WeightDelta current={values.weight} previous={lastWeight} />
                        </>
                    )}
                </p>
            )}
        </div>

        <SegmentedControl
            label="Energi"
            value={values.energy}
            onChange={(value) => onField('energy', value)}
            options={OPTIONS_1_TO_10}
        />
        <SegmentedControl
            label="Søvn"
            value={values.sleep}
            onChange={(value) => onField('sleep', value)}
            options={OPTIONS_1_TO_10}
        />
        <SegmentedControl
            label="Hvor godt fulgte du mat- og treningsplanen?"
            value={values.accuracy}
            onChange={(value) => onField('accuracy', value)}
            options={OPTIONS_1_TO_10}
        />

        <div className="checkin-sessions grid grid-cols-2 gap-4">
            <SessionStepper
                label="Styrkeøkter"
                value={values.strengthSessions}
                onChange={(value) => onField('strengthSessions', value)}
            />
            <SessionStepper
                label="Cardio"
                value={values.cardioSessions}
                onChange={(value) => onField('cardioSessions', value)}
            />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className={`flex items-center gap-4 p-4 rounded-xl cursor-pointer border transition-colors ${values.stepsReached ? 'bg-accent/10 border-accent/20' : 'bg-surface-50 border-surface-200'}`}>
                <input type="checkbox" checked={values.stepsReached} onChange={(event) => { haptic('toggle'); onField('stepsReached', event.target.checked); }} className="sr-only" />
                <div className={`w-6 h-6 rounded-full flex items-center justify-center flex-shrink-0 transition-colors duration-200 ${values.stepsReached ? 'bg-accent text-white border-2 border-accent' : 'border-2 border-surface-300 bg-white text-transparent'}`}>
                    <Check size={14} className={`transition-transform duration-base ease-spring ${values.stepsReached ? 'scale-100' : 'scale-[0.6]'}`} />
                </div>
                <div>
                    <p className="font-medium">Skrittmål nådd</p>
                    <p className="text-sm text-ink-muted">{(stepGoal || 10000).toLocaleString('nb-NO')} skritt</p>
                </div>
            </label>
            <label className={`flex items-center gap-4 p-4 rounded-xl cursor-pointer border transition-colors ${values.takenSupplements ? 'bg-accent/10 border-accent/20' : 'bg-surface-50 border-surface-200'}`}>
                <input type="checkbox" checked={values.takenSupplements} onChange={(event) => { haptic('toggle'); onField('takenSupplements', event.target.checked); }} className="sr-only" />
                <div className={`w-6 h-6 rounded-full flex items-center justify-center flex-shrink-0 transition-colors duration-200 ${values.takenSupplements ? 'bg-accent text-white border-2 border-accent' : 'border-2 border-surface-300 bg-white text-transparent'}`}>
                    <Check size={14} className={`transition-transform duration-base ease-spring ${values.takenSupplements ? 'scale-100' : 'scale-[0.6]'}`} />
                </div>
                <div>
                    <p className="font-medium">Kosttilskudd tatt</p>
                </div>
            </label>
        </div>

        <TextArea
            id="checkin-comment"
            label="Kommentar, valgfritt"
            value={values.comment}
            onChange={(event) => onField('comment', event.target.value)}
            maxLength={5000}
            inputClassName="h-28"
            placeholder="Hvordan har uken vært?"
        />

        {showImages && (
            <div>
                <InputLabel>Bilder, valgfritt</InputLabel>
                {images.length > 0 && (
                    <div className="grid grid-cols-4 gap-2 mb-3">
                        {images.map((img, idx) => (
                            <div key={`${img}-${idx}`} className="relative aspect-square">
                                <button
                                    type="button"
                                    onClick={() => onOpenImage?.(images, idx)}
                                    aria-label={`Vis bilde ${idx + 1} i full størrelse`}
                                    className="block h-full w-full rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
                                >
                                    <img src={getThumbnail(img)} className="h-full w-full rounded-lg object-cover" alt="" />
                                </button>
                                <button
                                    type="button"
                                    onClick={() => onRemoveImage(idx)}
                                    aria-label={`Fjern bilde ${idx + 1}`}
                                    className="absolute -right-2 -top-2 flex h-10 w-10 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
                                >
                                    <span className="flex h-6 w-6 items-center justify-center rounded-full bg-ink text-white"><X size={14} /></span>
                                </button>
                            </div>
                        ))}
                    </div>
                )}
                <label className={`flex items-center justify-center gap-2 rounded-xl border border-dashed border-surface-200 px-4 py-3 text-sm font-medium text-ink-muted transition-colors hover:border-surface-300 hover:bg-surface-50 ${isUploading ? 'pointer-events-none opacity-50' : 'cursor-pointer'}`}>
                    {isUploading ? <CircleNotch className="animate-spin" size={18} /> : <Camera size={18} />}
                    {isUploading ? 'Laster opp…' : 'Legg til bilde'}
                    <input type="file" accept="image/*" multiple className="sr-only" onChange={onPickImages} />
                </label>
            </div>
        )}
    </div>
);

const ReceiptNote = React.forwardRef((props, ref) => (
    <div ref={ref} tabIndex={-1} className="flex items-center gap-3 px-1 outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-lg">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent/10 text-accent">
            <Check size={16} aria-hidden="true" />
        </span>
        <div className="min-w-0">
            <p className="text-base font-semibold">Rapport sendt</p>
        </div>
    </div>
));

const CheckInView = React.memo(({
    checkins = [],
    onNewCheckin,
    onDelete,
    onUpdate,
    canEdit = false,
    canDownloadImages = false,
    isReadOnly,
    isPreview = false,
    canDelete = !isReadOnly,
    stepGoal,
    hideForm = false,
    draftKey = 'default',
    uploadUserId,
    startDate,
    totalWeeks
}) => {
    const toast = useToast();
    const isRail = useShellRail();
    const [composing, setComposing] = useState(false);
    const [lightbox, setLightbox] = useState({ isOpen: false, images: [], index: 0 });
    const [isCompressing, setIsCompressing] = useState(false);
    const [errorMessage, setErrorMessage] = useState('');
    const [weightFieldError, setWeightFieldError] = useState('');
    // idle → sending (armed) → revealing (bølgen går) → done
    const [phase, setPhase] = useState('idle');
    const [receipt, setReceipt] = useState(null);
    const [hadReportAtSubmit, setHadReportAtSubmit] = useState(false);
    // Skjemaet viser forrige vekt slik den var da du trykket Send, så det ikke hopper rett før bølgen.
    const [lastWeightAtSubmit, setLastWeightAtSubmit] = useState(null);
    const isSubmitting = phase === 'sending';
    const phaseBusy = phase === 'sending' || phase === 'revealing';
    const phaseRef = useRef(phase);
    phaseRef.current = phase;
    const submitGuardRef = useRef(false);
    const sendButtonRef = useRef(null);
    const sendBarRef = useRef(null);
    const noteRef = useRef(null);
    const anchorBeforeRef = useRef(null);
    const releaseHoldRef = useRef(null);
    const [formData, setFormData] = useState(INITIAL_FORM_DATA);
    const [restoredDraft, setRestoredDraft] = useState(false);
    const [editingId, setEditingId] = useState(null);
    const [editForm, setEditForm] = useState(null);
    const [editError, setEditError] = useState('');
    const [editWeightError, setEditWeightError] = useState('');
    const [isSavingEdit, setIsSavingEdit] = useState(false);
    const [expandedIds, setExpandedIds] = useState(() => new Set());
    const weightInputRef = React.useRef(null);
    const confirmDialog = useConfirm();
    const storageKey = `jnm_checkin_draft_${draftKey}`;

    const sortedCheckins = Array.isArray(checkins) ? checkins : [];
    const thisWeekReport = useMemo(
        () => sortedCheckins.find(entry => isSameWeek(parseEntryDate(entry))) || null,
        [sortedCheckins]
    );
    const featuredReport = thisWeekReport || ((isReadOnly || hideForm || isPreview) ? sortedCheckins[0] || null : null);
    const olderReports = useMemo(
        () => featuredReport ? sortedCheckins.filter(entry => entry.id !== featuredReport.id) : sortedCheckins,
        [sortedCheckins, featuredReport]
    );
    const showForm = !isPreview && !isReadOnly && !hideForm && (composing || !thisWeekReport || phaseBusy);
    // Skjemaet skal se likt ut mens bølgen går, selv om rapporten nå finnes.
    const formHasReport = phaseBusy ? hadReportAtSubmit : Boolean(thisWeekReport);
    const planWeek = getPlanWeek(startDate, totalWeeks);
    const weekRange = formatWeekRange(featuredReport ? parseEntryDate(featuredReport) : new Date());
    const hasDraftContent = Boolean(
        formData.weight ||
        formData.comment ||
        formData.images.length > 0 ||
        formData.energy !== INITIAL_FORM_DATA.energy ||
        formData.sleep !== INITIAL_FORM_DATA.sleep ||
        formData.accuracy !== INITIAL_FORM_DATA.accuracy ||
        formData.strengthSessions !== INITIAL_FORM_DATA.strengthSessions ||
        formData.cardioSessions !== INITIAL_FORM_DATA.cardioSessions ||
        formData.stepsReached !== INITIAL_FORM_DATA.stepsReached ||
        formData.takenSupplements !== INITIAL_FORM_DATA.takenSupplements
    );

    useEffect(() => {
        if (isPreview || isReadOnly || hideForm) return;
        try {
            const savedDraft = localStorage.getItem(storageKey);
            if (savedDraft) {
                const parsedDraft = JSON.parse(savedDraft);
                setFormData(prev => ({ ...prev, ...parsedDraft }));
                setRestoredDraft(true);
                if (thisWeekReport) setComposing(true);
            }
        } catch (e) {
            console.error('[CheckIn] Kunne ikke laste utkast:', e);
        }
    }, [storageKey, isReadOnly, hideForm, isPreview]);

    useEffect(() => {
        if (isPreview || isReadOnly || hideForm || !showForm || phaseBusy) return;

        const timeoutId = setTimeout(() => {
            try {
                if (hasDraftContent) {
                    localStorage.setItem(storageKey, JSON.stringify(formData));
                } else {
                    localStorage.removeItem(storageKey);
                    // Tømt skjema er et nytt utkast: neste innhold får ny nøkkel.
                    clearSubmissionKey(storageKey);
                }
            } catch (e) {
                console.error('[CheckIn] Kunne ikke lagre utkast:', e);
            }
        }, 350);

        return () => clearTimeout(timeoutId);
    }, [formData, hasDraftContent, storageKey, isReadOnly, hideForm, showForm, isPreview, phaseBusy]);

    const closeLightbox = useCallback(() => {
        setLightbox(prev => ({ ...prev, isOpen: false }));
    }, []);

    const openLightbox = useCallback((images, index) => {
        setLightbox({ isOpen: true, images, index });
    }, []);

    const handleImageUpload = useCallback(async (e) => {
        if (isPreview) return;
        const files = Array.from(e.target.files);
        e.target.value = '';
        if (files.length === 0) return;
        if (!uploadUserId) {
            setErrorMessage('Mangler bruker for opplasting. Last inn siden på nytt og prøv igjen.');
            return;
        }
        setIsCompressing(true);
        setErrorMessage('');
        try {
            const uploadPromises = files.map(async (file) => {
                const base64Image = await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(reader.result);
                    reader.onerror = () => reject(new Error('Kunne ikke lese fil: ' + file.name));
                    reader.readAsDataURL(file);
                });

                const result = await api.uploadImage(base64Image, uploadUserId, 'checkin');
                if (result.authError) {
                    throw new Error('Autentisering feilet');
                }
                return result.data.url;
            });
            const results = await Promise.allSettled(uploadPromises);
            const uploadedUrls = [];
            const failedCount = results.filter(r => r.status === 'rejected').length;
            for (const result of results) {
                if (result.status === 'fulfilled') uploadedUrls.push(result.value);
            }
            if (uploadedUrls.length > 0) {
                setFormData(prev => ({ ...prev, images: [...prev.images, ...uploadedUrls] }));
            }
            if (failedCount > 0) {
                setErrorMessage(`${failedCount} av ${results.length} bilder ble ikke lastet opp. Prøv igjen.`);
            }
        } catch (err) {
            console.error('[CheckIn] Bildeopplasting feilet:', err);
            setErrorMessage('Bildeopplasting feilet. Sjekk tilkoblingen og prøv igjen.');
        } finally {
            setIsCompressing(false);
        }
    }, [uploadUserId, isPreview]);

    const removeImage = useCallback((indexToRemove) => {
        setFormData(prev => ({ ...prev, images: prev.images.filter((_, index) => index !== indexToRemove) }));
    }, []);

    const lastWeight = useMemo(() => {
        const last = sortedCheckins.find(c => c.weight && parseFloat(c.weight) > 0);
        return last ? parseFloat(last.weight) : null;
    }, [sortedCheckins]);

    const previousWeightFor = useCallback((entry) => {
        const index = sortedCheckins.findIndex(item => item.id === entry.id);
        const older = sortedCheckins.slice(index + 1).find(item => item.weight && parseFloat(item.weight) > 0);
        return older ? parseFloat(older.weight) : null;
    }, [sortedCheckins]);

    const updateField = useCallback((field, value) => {
        setFormData(prev => ({ ...prev, [field]: value }));
        if (field === 'weight') setWeightFieldError('');
    }, []);

    const dismissDraftNotice = useCallback(() => setRestoredDraft(false), []);

    const startCompose = useCallback(() => {
        if (isPreview) return;
        setFormData(INITIAL_FORM_DATA);
        setRestoredDraft(false);
        setErrorMessage('');
        setWeightFieldError('');
        setPhase('idle');
        setReceipt(null);
        setComposing(true);
    }, [isPreview]);

    const cancelCompose = useCallback(() => {
        setComposing(false);
        setFormData(INITIAL_FORM_DATA);
        setRestoredDraft(false);
        try { localStorage.removeItem(storageKey); } catch (e) {}
        // Et forkastet utkast skal ikke dele nøkkel med neste rapport.
        clearSubmissionKey(storageKey);
    }, [storageKey]);

    // Duo rail back when composing over an existing weekly report.
    useRegisterRailBack('checkin-compose', Boolean(composing && thisWeekReport && !hideForm && !phaseBusy), cancelCompose);

    const clearDraft = useCallback(() => {
        try { localStorage.removeItem(storageKey); } catch (e) {}
        clearSubmissionKey(storageKey);
        setRestoredDraft(false);
    }, [storageKey]);

    const finishSubmit = useCallback(() => {
        clearDraft();
        setComposing(false);
        setFormData(INITIAL_FORM_DATA);
    }, [clearDraft]);

    const handleWaveFinish = useCallback((snapshot) => {
        anchorBeforeRef.current = snapshot;
        finishSubmit();
        setPhase('done');
    }, [finishSubmit]);

    // Bytte fra bølgens kvittering til den vanlige visningen uten at kvitteringen flytter seg.
    useLayoutEffect(() => {
        if (phase !== 'done') return;
        const before = anchorBeforeRef.current;
        anchorBeforeRef.current = null;
        releaseHoldRef.current?.();
        releaseHoldRef.current = keepInPlace(noteRef.current, before);
        noteRef.current?.focus({ preventScroll: true });
    }, [phase]);

    useEffect(() => () => { releaseHoldRef.current?.(); }, []);

    const handleSubmit = useCallback(async (e) => {
        e.preventDefault();
        if (isPreview || submitGuardRef.current || phaseRef.current === 'sending' || phaseRef.current === 'revealing') return;
        const weightNum = parseFloat(formData.weight);
        if (!formData.weight || isNaN(weightNum) || weightNum < 20 || weightNum > 500) {
            setWeightFieldError('Skriv inn en gyldig vekt mellom 20 og 500 kg.');
            weightInputRef.current?.focus();
            return;
        }
        setWeightFieldError('');
        haptic('save');
        submitGuardRef.current = true;
        setHadReportAtSubmit(Boolean(thisWeekReport));
        setLastWeightAtSubmit(lastWeight);
        setReceipt(null);
        setPhase('sending');
        setErrorMessage('');
        try {
            const newEntry = {
                id: Date.now(),
                date: todayLocalISODate(),
                timestamp: Date.now(),
                ...formData,
                idempotencyKey: getSubmissionKey(storageKey)
            };
            const saved = await onNewCheckin(newEntry);
            if (saved === null) {
                // Ingenting ble lagret (utløpt innlogging): behold skjemaet og utkastet.
                setPhase('idle');
            } else if (saved && typeof saved === 'object') {
                // Serveren har lagret: utkastet må bort nå, ikke først når bølgen er ferdig.
                clearDraft();
                setReceipt(saved);
                setPhase('revealing');
            } else {
                finishSubmit();
                setPhase('idle');
                toast('Rapport sendt');
            }
        } catch (error) {
            console.error('Checkin-innsending feilet:', error);
            setErrorMessage('Kunne ikke sende rapporten. Prøv igjen.');
            setPhase('idle');
        } finally {
            submitGuardRef.current = false;
        }
    }, [formData, onNewCheckin, finishSubmit, clearDraft, toast, isPreview, thisWeekReport, lastWeight, storageKey]);

    const [visibleReportCount, setVisibleReportCount] = useState(REPORT_BATCH_SIZE);
    const visibleCheckins = useMemo(
        () => olderReports.slice(0, visibleReportCount),
        [olderReports, visibleReportCount]
    );
    const hasMoreReports = visibleReportCount < olderReports.length;
    const handleShowMoreReports = useCallback(() => {
        setVisibleReportCount(count => count + REPORT_BATCH_SIZE);
    }, []);

    const startEdit = useCallback((entry) => {
        setEditingId(entry.id);
        setExpandedIds(prev => new Set(prev).add(entry.id));
        setEditForm({
            weight: entry.weight != null ? String(entry.weight) : '',
            energy: String(entry.energy ?? 5),
            sleep: String(entry.sleep ?? 5),
            accuracy: String(entry.accuracy ?? 5),
            strengthSessions: String(entry.strengthSessions ?? 0),
            cardioSessions: String(entry.cardioSessions ?? 0),
            stepsReached: Boolean(entry.stepsReached),
            takenSupplements: Boolean(entry.takenSupplements),
            comment: entry.comment || ''
        });
        setEditError('');
        setEditWeightError('');
    }, []);

    const cancelEdit = useCallback(() => {
        setEditingId(null);
        setEditForm(null);
        setEditError('');
        setEditWeightError('');
    }, []);

    const updateEditField = useCallback((field, value) => {
        setEditForm(prev => prev ? { ...prev, [field]: value } : prev);
        if (field === 'weight') setEditWeightError('');
    }, []);

    const submitEdit = useCallback(async (e) => {
        e.preventDefault();
        if (!editForm || !editingId) return;
        const weightNum = parseFloat(editForm.weight);
        if (!editForm.weight || isNaN(weightNum) || weightNum < 20 || weightNum > 500) {
            setEditWeightError('Skriv inn en gyldig vekt mellom 20 og 500 kg.');
            return;
        }
        setEditWeightError('');
        haptic('save');
        setIsSavingEdit(true);
        setEditError('');
        try {
            await onUpdate(editingId, {
                weight: weightNum,
                energy: parseInt(editForm.energy, 10),
                sleep: parseInt(editForm.sleep, 10),
                accuracy: parseInt(editForm.accuracy, 10),
                strengthSessions: parseInt(editForm.strengthSessions, 10) || 0,
                cardioSessions: parseInt(editForm.cardioSessions, 10) || 0,
                stepsReached: Boolean(editForm.stepsReached),
                takenSupplements: Boolean(editForm.takenSupplements),
                comment: editForm.comment || ''
            });
            setEditingId(null);
            setEditForm(null);
        } catch (err) {
            console.error('Edit feilet:', err);
            setEditError('Kunne ikke lagre endringene. Prøv igjen.');
        } finally {
            setIsSavingEdit(false);
        }
    }, [editForm, editingId, onUpdate]);

    const toggleExpanded = useCallback((id) => {
        setExpandedIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    }, []);

    const renderReportBody = (entry) => {
        const displayImages = getEntryImages(entry);
        return (
            <>
                <ReportMetrics report={entry} className="mb-4" />
                {entry.comment && (
                    <p className="text-sm text-ink-muted bg-surface-50 p-3 rounded-lg mb-4">{entry.comment}</p>
                )}
                {displayImages.length > 0 && (
                    <div className="flex gap-2 overflow-x-auto hide-scrollbar">
                        {displayImages.map((img, idx) => (
                            <button
                                key={`${entry.id}-${idx}`}
                                type="button"
                                onClick={() => openLightbox(displayImages, idx)}
                                aria-label={`Vis rapportbilde ${idx + 1} i full størrelse`}
                                className="h-16 w-16 flex-none overflow-hidden rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
                            >
                                <img
                                    src={getThumbnail(img)}
                                    loading="lazy"
                                    className="h-full w-full object-cover"
                                    alt={`Rapportbilde ${idx + 1}`}
                                />
                            </button>
                        ))}
                    </div>
                )}
            </>
        );
    };

    const renderEditForm = (entry) => (
        <form onSubmit={submitEdit} className="space-y-5">
            <div className="flex items-center justify-between">
                <p className="font-medium">{formatDateNO(entry.date)}</p>
                <span className="text-xs text-ink-muted">Redigerer</span>
            </div>
            <CheckinFields
                values={editForm}
                onField={updateEditField}
                lastWeight={previousWeightFor(entry)}
                stepGoal={stepGoal}
                weightError={editWeightError}
                showImages={false}
            />
            {editError && (
                <div className="flex items-center gap-3 bg-error/10 border border-error/20 text-error px-4 py-3 rounded-xl text-sm">
                    <WarningCircle size={18} />
                    {editError}
                </div>
            )}
            <div className="flex gap-2">
                <Button type="button" variant="ghost" onClick={cancelEdit} disabled={isSavingEdit} className="flex-1">
                    Avbryt
                </Button>
                <Button type="submit" disabled={isSavingEdit} className="flex-1">
                    {isSavingEdit ? <CircleNotch className="animate-spin" size={18} /> : <FloppyDisk size={18} />}
                    {isSavingEdit ? 'Lagrer…' : 'Lagre'}
                </Button>
            </div>
        </form>
    );

    const renderFeaturedCard = (featuredReport) => (
        <Card className="report-card p-5" data-report-tone={getReportTone(featuredReport)}>
            {editingId === featuredReport.id && editForm ? (
                renderEditForm(featuredReport)
            ) : (
                <>
                    <div className="flex justify-between items-start gap-3 mb-6">
                        <div className="min-w-0">
                            <p className="flex flex-wrap items-baseline gap-x-2 tabular-nums">
                                <span className="text-2xl font-semibold leading-8">
                                    {formatWeight(featuredReport.weight)}
                                    <span className="ml-1 text-sm font-normal text-ink-muted">kg</span>
                                </span>
                                {previousWeightFor(featuredReport) != null && (
                                    <WeightDelta className="text-sm" current={featuredReport.weight} previous={previousWeightFor(featuredReport)} />
                                )}
                            </p>
                            <p className="mt-1 text-sm text-ink-muted">{formatDateNO(featuredReport.date)}</p>
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-2">
                            {canEdit && onUpdate && (
                                <IconButton type="button" onClick={() => startEdit(featuredReport)} aria-label="Rediger rapport" tone="accent">
                                    <PencilSimple size={16} />
                                </IconButton>
                            )}
                            {canDelete && onDelete && (
                                <IconButton
                                    type="button"
                                    onClick={async () => {
                                        if (await confirmDialog('Slett denne rapporten?', { title: 'Slett rapport', confirmText: 'Slett', destructive: true })) {
                                            onDelete(featuredReport.id);
                                        }
                                    }}
                                    aria-label="Slett rapport"
                                    tone="danger"
                                >
                                    <Trash size={16} />
                                </IconButton>
                            )}
                        </div>
                    </div>
                    {renderReportBody(featuredReport)}
                    {!isPreview && !isReadOnly && !hideForm && thisWeekReport && (
                        <Button variant="secondary" size="sm" className="mt-5" onClick={startCompose}>
                            <Plus size={16} /> Send ny rapport
                        </Button>
                    )}
                </>
            )}
        </Card>
    );

    return (
        <div className={`space-y-5 stagger-children ${showForm ? 'pb-52 duo:pb-24' : 'pb-32 duo:pb-8'}`}>
            {lightbox.isOpen && (
                <React.Suspense fallback={<ImageViewerLoading onClose={closeLightbox} />}>
                    <ImageModal canDownload={canDownloadImages} images={lightbox.images} initialIndex={lightbox.index} onClose={closeLightbox} />
                </React.Suspense>
            )}

            <div className="px-1">
                <p className="section-label">{isReadOnly ? 'Siste rapport' : 'Denne uken'}</p>
                <p className="text-sm text-ink-muted mt-1">
                    {planWeek ? `Uke ${planWeek} · ${weekRange}` : weekRange}
                </p>
            </div>

            {featuredReport && !showForm && (
                <>
                    {phase === 'done' && receipt && featuredReport.id === receipt.id && <ReceiptNote ref={noteRef} />}
                    {renderFeaturedCard(featuredReport)}
                </>
            )}

            {showForm && (
                <WaveReveal
                    armed={phaseBusy}
                    revealed={phase === 'revealing'}
                    source={sendButtonRef}
                    getAnchorTop={() => stickyHeaderBottom('.app-header') + 16}
                    onFinish={handleWaveFinish}
                    fadeWith={sendBarRef}
                    className="bg-surface-50 -mx-[var(--app-gutter-x)]"
                    layerClassName="px-[var(--app-gutter-x)]"
                    revealedContent={receipt ? (
                        <div className="space-y-5">
                            <ReceiptNote />
                            {renderFeaturedCard(receipt)}
                        </div>
                    ) : null}
                >
                <form id="weekly-checkin-form" onSubmit={handleSubmit}>
                    <fieldset disabled={isPreview} className="min-w-0 space-y-5">
                    {restoredDraft && (
                        <Card className="border-success/20 bg-success/10 px-4 py-2.5">
                            <div className="flex items-center justify-between gap-3">
                                <div>
                                    <p className="font-medium text-success">Utkast gjenopprettet</p>
                                </div>
                                <IconButton
                                    onClick={dismissDraftNotice}
                                    className="-mr-2 text-success hover:text-ink"
                                    aria-label="Skjul melding om gjenopprettet utkast"
                                >
                                    <X size={16} />
                                </IconButton>
                            </div>
                        </Card>
                    )}
                    <Card className="checkin-form-card p-5 space-y-5">
                        <div className="flex items-start justify-between gap-3">
                            <div>
                                <h3 className="section-title">{formHasReport ? 'Ny rapport' : 'Ukesrapport'}</h3>
                                {formHasReport && (
                                    <p className="text-sm text-ink-muted mt-1">Denne sendes i tillegg til ukesrapporten du allerede har sendt.</p>
                                )}
                            </div>
                            {hasDraftContent && (
                                <span className="shrink-0 text-xs font-medium text-ink-muted bg-surface-100 px-2 py-1 rounded-full">
                                    Utkast lagret
                                </span>
                            )}
                        </div>
                        <CheckinFields
                            values={formData}
                            onField={updateField}
                            lastWeight={phaseBusy ? lastWeightAtSubmit : lastWeight}
                            stepGoal={stepGoal}
                            weightError={weightFieldError}
                            weightInputRef={weightInputRef}
                            images={formData.images}
                            onPickImages={handleImageUpload}
                            onRemoveImage={removeImage}
                            isUploading={isCompressing}
                            onOpenImage={openLightbox}
                        />
                    </Card>

                    {errorMessage && (
                        <div className="flex items-center gap-3 bg-error/10 border border-error/20 text-error px-4 py-3 rounded-xl text-sm">
                            <WarningCircle size={18} />
                            {errorMessage}
                        </div>
                    )}

                    {formHasReport && !isRail && (
                        <Button type="button" variant="ghost" className="w-full duo:hidden" onClick={cancelCompose} disabled={phaseBusy}>
                            Avbryt
                        </Button>
                    )}
                    </fieldset>
                </form>
                </WaveReveal>
            )}

            {showForm && (
                <div
                    ref={sendBarRef}
                    className={`plan-save-bar wave-leaving-bar fixed inset-x-0 z-40 border-t border-surface-200/80 bg-surface-50/95 backdrop-blur-xl${phase === 'revealing' ? ' is-leaving' : ''}`}
                    style={{ bottom: 'calc(4.35rem + env(safe-area-inset-bottom, 0px))' }}
                >
                    <div className="header-inner mx-auto flex items-center gap-2 py-2.5">
                        {formHasReport ? (
                            !isRail && (
                            <Button type="button" variant="ghost" onClick={cancelCompose} disabled={phaseBusy} className="hidden duo:inline-flex">
                                Avbryt
                            </Button>
                            )
                        ) : (
                            <span className="hidden flex-1 duo:block" aria-hidden="true" />
                        )}
                        <Button
                            ref={sendButtonRef}
                            type="submit"
                            form="weekly-checkin-form"
                            className="flex-1 duo:flex-none"
                            disabled={isPreview || phaseBusy || isCompressing}
                        >
                            {phase === 'revealing' ? <Check size={18} /> : isSubmitting ? <CircleNotch className="animate-spin" size={18} /> : <FloppyDisk size={18} />}
                            {phase === 'revealing' ? 'Sendt' : isSubmitting ? 'Sender…' : 'Send rapport'}
                        </Button>
                    </div>
                </div>
            )}

            {(olderReports.length > 0 || (!featuredReport && !showForm)) && (
                <div className={showForm || thisWeekReport ? 'pt-4 border-t border-surface-200' : ''}>
                    {olderReports.length > 0 && (
                        <div className="mb-4 px-1">
                            <p className="section-label">Tidligere rapporter</p>
                            <p className="text-sm text-ink-muted mt-1">
                                {`${olderReports.length} rapport${olderReports.length > 1 ? 'er' : ''}`}
                            </p>
                        </div>
                    )}

                    {olderReports.length === 0 ? (
                        <EmptyState icon={Pulse} title="Ingen ukesrapporter ennå" />
                    ) : (
                        <div className="space-y-2">
                            {visibleCheckins.map((entry) => {
                                const isEditing = editingId === entry.id;
                                const isExpanded = expandedIds.has(entry.id) || isEditing;
                                const previousWeight = previousWeightFor(entry);

                                if (isEditing && editForm) {
                                    return (
                                        <Card key={entry.id} className="report-card p-5" data-report-tone={getReportTone(entry)}>
                                            {renderEditForm(entry)}
                                        </Card>
                                    );
                                }

                                return (
                                    <Card key={entry.id} className="report-card overflow-hidden" data-report-tone={getReportTone(entry)}>
                                        <div className="flex items-center gap-2 px-4 py-3">
                                            <button
                                                type="button"
                                                data-testid="checkin-history-row"
                                                className="flex min-w-0 flex-1 items-center gap-3 text-left duo:min-h-11"
                                                onClick={() => toggleExpanded(entry.id)}
                                                aria-expanded={isExpanded}
                                            >
                                                <div className="min-w-0 flex-1">
                                                    <p className="font-medium truncate">{formatDateNO(entry.date)}</p>
                                                    <p className="text-sm text-ink-muted tabular-nums">
                                                        {formatWeight(entry.weight)} kg
                                                        {previousWeight != null && (
                                                            <>
                                                                {' · '}
                                                                <WeightDelta current={entry.weight} previous={previousWeight} />
                                                            </>
                                                        )}
                                                    </p>
                                                </div>
                                                <CaretDown size={18} className={`shrink-0 text-ink-faint transition-transform duration-slow ease-spring-snappy ${isExpanded ? 'rotate-180' : ''}`} />
                                            </button>
                                            {canEdit && onUpdate && (
                                                <IconButton type="button" onClick={() => startEdit(entry)} aria-label="Rediger rapport" tone="accent">
                                                    <PencilSimple size={16} />
                                                </IconButton>
                                            )}
                                            {canDelete && onDelete && (
                                                <IconButton
                                                    type="button"
                                                    onClick={async () => {
                                                        if (await confirmDialog('Slett denne rapporten?', { title: 'Slett rapport', confirmText: 'Slett', destructive: true })) {
                                                            onDelete(entry.id);
                                                        }
                                                    }}
                                                    aria-label="Slett rapport"
                                                    tone="danger"
                                                >
                                                    <Trash size={16} />
                                                </IconButton>
                                            )}
                                        </div>
                                        {isExpanded && (
                                            <div className="border-t border-surface-100 px-4 py-4">
                                                {renderReportBody(entry)}
                                            </div>
                                        )}
                                    </Card>
                                );
                            })}
                            {hasMoreReports && (
                                <Button variant="secondary" size="md" className="w-full" onClick={handleShowMoreReports}>
                                    Vis flere rapporter ({Math.min(REPORT_BATCH_SIZE, olderReports.length - visibleReportCount)})
                                </Button>
                            )}
                        </div>
                    )}
                </div>
            )}

            <p className="sr-only" role="status" aria-live="polite">{phase === 'revealing' ? 'Rapport sendt' : ''}</p>
        </div>
    );
});

export default CheckInView;
