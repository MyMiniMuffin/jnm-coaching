import { isDuoDevice } from '../lib/shellMode';
import { useDuoMenu } from '../lib/useDuoMenu';
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { ForkKnife, Barbell, PencilSimple, CircleNotch, Check, FileText, Plus, Trash, ArrowUp, ArrowDown, ListChecks, DownloadSimple, UploadSimple, ArrowBendDownRight, DotsThree } from '@phosphor-icons/react';
import { Card, Button, EmptyState, TextArea } from '../components/ui';
import { useConfirm } from '../components/ConfirmDialog';
import { haptic } from '../lib/haptic';
import {
    createSection,
    getPlanTemplate,
    parsePlainTextPlan,
    parsePlan,
    serializePlan,
    serializePlanAsPlainText
} from '../lib/planFormat';

const ExerciseName = ({ text }) => {
    const value = text.trim();
    if (!/^https?:\/\/\S+$/i.test(value)) return text;
    try {
        new URL(value);
    } catch {
        return text;
    }

    return (
        <a href={value} target="_blank" rel="noopener noreferrer" title={value}
            className="inline-flex min-h-11 items-center text-accent underline underline-offset-4">
            Se øvelse
        </a>
    );
};

const moveInArray = (items, from, to) => {
    if (to < 0 || to >= items.length) return items;
    const next = [...items];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    return next;
};

const SmallIconButton = ({ label, disabled = false, tone = 'neutral', compact = false, children, ...props }) => (
    <button
        type="button"
        aria-label={label}
        title={label}
        disabled={disabled}
        className={`inline-flex shrink-0 items-center justify-center rounded-lg transition-colors disabled:opacity-25 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${compact ? 'h-11 w-11 sm:h-10 sm:w-10' : 'h-11 w-11'} ${tone === 'danger' ? 'text-ink-faint hover:bg-error/10 hover:text-error' : 'text-ink-muted hover:bg-surface-100 hover:text-ink'}`}
        {...props}
    >
        {children}
    </button>
);

const RowMenu = ({ label, items }) => {
    const [open, setOpen] = useState(false);
    const menuRef = useRef(null);
    useDuoMenu(menuRef, open);

    useEffect(() => {
        if (!open) return;
        const close = (event) => {
            if (event.type === 'keydown' && event.key !== 'Escape') return;
            if (event.type === 'pointerdown' && menuRef.current?.contains(event.target)) return;
            setOpen(false);
        };
        document.addEventListener('pointerdown', close);
        document.addEventListener('keydown', close);
        return () => {
            document.removeEventListener('pointerdown', close);
            document.removeEventListener('keydown', close);
        };
    }, [open]);

    return (
        <div className="relative" ref={menuRef} data-swipe-ignore="true">
            <SmallIconButton
                compact
                label={label}
                aria-haspopup="menu"
                aria-expanded={open}
                onClick={() => setOpen(value => !value)}
            >
                <DotsThree size={16} />
            </SmallIconButton>
            {open && (
                <div
                    role="menu"
                    aria-label={label}
                    className="absolute right-0 bottom-full z-20 mb-1 min-w-[11rem] rounded-xl border border-surface-200 bg-white p-1 shadow-lg"
                >
                    {items.map(item => (
                        <button
                            key={item.label}
                            type="button"
                            role="menuitem"
                            disabled={item.disabled}
                            onClick={() => {
                                if (item.disabled) return;
                                setOpen(false);
                                item.onClick();
                            }}
                            className={`flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                                item.tone === 'danger' ? 'text-error hover:bg-error/10' : 'text-ink hover:bg-surface-100'
                            }`}
                        >
                            {item.icon}
                            {item.label}
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
};

const AutoGrowTextarea = ({ value, onChange, ...props }) => {
    const ref = useRef(null);

    useEffect(() => {
        const field = ref.current;
        if (!field) return;
        const duo = isDuoDevice();
        const resize = () => {
            field.style.height = 'auto';
            const border = duo ? field.offsetHeight - field.clientHeight : 0;
            field.style.height = `${field.scrollHeight + border}px`;
        };
        resize();
        if (!duo) return;
        let width = field.clientWidth;
        const observer = new ResizeObserver(() => {
            if (field.clientWidth === width) return;
            width = field.clientWidth;
            resize();
        });
        observer.observe(field);
        return () => observer.disconnect();
    }, [value]);

    return (
        <textarea
            ref={ref}
            rows={1}
            value={value}
            onChange={onChange}
            {...props}
        />
    );
};

const PlanSection = React.memo(({ type, content, onSave, isReadOnly, isArchived = false, canEnableNotifications = false, pushBusy = false, onEnableNotifications, planTitle, onEditingChange, heading = null, panelProps = null, headerActions = null, headerExtra = null }) => {
    const confirmDialog = useConfirm();
    const [isEditing, setIsEditing] = useState(false);
    const [isSaving, setIsSaving] = useState(false);
    const [draft, setDraft] = useState(() => parsePlan(content, type));
    const [saveState, setSaveState] = useState('idle');
    const [showTools, setShowTools] = useState(false);
    const [showTextImport, setShowTextImport] = useState(false);
    const [importText, setImportText] = useState('');
    const [importError, setImportError] = useState('');
    const importFileRef = useRef(null);
    const parsedPlan = useMemo(() => parsePlan(content, type), [content, type]);

    useEffect(() => {
        if (isEditing) return;
        setDraft(parsedPlan);
        setSaveState('idle');
    }, [parsedPlan, isEditing]);

    useEffect(() => {
        if (saveState !== 'saved') return;
        const timeoutId = setTimeout(() => setSaveState('idle'), 1800);
        return () => clearTimeout(timeoutId);
    }, [saveState]);

    const Icon = type === 'diet' ? ForkKnife : Barbell;
    const title = planTitle || (type === 'diet' ? 'Matplan' : 'Treningsplan');
    const itemPlaceholder = type === 'diet'
        ? 'For eksempel: Havregrøt med bær'
        : 'For eksempel: Knebøy';
    const editorHint = type === 'diet'
        ? 'Legg inn matvarer med mengde, og bruk valg for alternativer eller tilbehør.'
        : 'Del planen inn i treningsdager eller andre fokusområder.';
    const canSave = saveState === 'dirty' && !isSaving;

    const markChanged = useCallback((update) => {
        setDraft(current => typeof update === 'function' ? update(current) : update);
        setSaveState('dirty');
    }, []);

    const handleStartEditing = useCallback(() => {
        setDraft(parsePlan(content, type));
        setSaveState('idle');
        setShowTextImport(false);
        setImportText('');
        setImportError('');
        setShowTools(false);
        setIsEditing(true);
        onEditingChange?.(true);
    }, [content, onEditingChange, type]);

    const handleSave = useCallback(async () => {
        if (!canSave) return;
        haptic('save');
        setIsSaving(true);
        setSaveState('saving');
        try {
            await onSave(serializePlan(draft));
            setSaveState('saved');
            setIsEditing(false);
            onEditingChange?.(false);
        } catch {
            setSaveState('dirty');
        } finally {
            setIsSaving(false);
        }
    }, [canSave, draft, onEditingChange, onSave]);

    const handleCancel = useCallback(() => {
        setDraft(parsePlan(content, type));
        setSaveState('idle');
        setShowTextImport(false);
        setImportText('');
        setImportError('');
        setIsEditing(false);
        onEditingChange?.(false);
    }, [content, onEditingChange, type]);

    const handleRequestCancel = useCallback(async () => {
        if (saveState === 'dirty') {
            const confirmed = await confirmDialog('Endringene dine blir ikke lagret.', {
                title: 'Forkast endringer?',
                confirmText: 'Forkast',
                destructive: true
            });
            if (!confirmed) return;
        }
        handleCancel();
    }, [confirmDialog, handleCancel, saveState]);

    const updateSection = useCallback((sectionIndex, update) => {
        markChanged(current => ({
            ...current,
            sections: current.sections.map((section, index) => index === sectionIndex ? update(section) : section)
        }));
    }, [markChanged]);

    const updateItem = useCallback((sectionIndex, itemIndex, field, value) => {
        updateSection(sectionIndex, section => ({
            ...section,
            items: section.items.map((item, index) => index === itemIndex ? { ...item, [field]: value } : item)
        }));
    }, [updateSection]);

    const focusItemField = useCallback((itemKey, field = 'text') => {
        requestAnimationFrame(() => {
            const el = document.querySelector(`[data-item-key="${itemKey}"][data-item-field="${field}"]`);
            if (!el) return;
            el.focus();
            if (typeof el.setSelectionRange === 'function' && typeof el.value === 'string') {
                const end = el.value.length;
                el.setSelectionRange(end, end);
            }
        });
    }, []);

    const addItem = useCallback((sectionIndex, afterIndex = null) => {
        const newItem = createSection('', [''], type).items[0];
        updateSection(sectionIndex, section => {
            const items = [...section.items];
            const insertAt = afterIndex === null ? items.length : afterIndex + 1;
            items.splice(insertAt, 0, newItem);
            return { ...section, items };
        });
        focusItemField(newItem.key);
    }, [focusItemField, type, updateSection]);

    const removeItem = useCallback((sectionIndex, itemIndex) => {
        updateSection(sectionIndex, section => ({
            ...section,
            items: section.items.filter((_, index) => index !== itemIndex)
        }));
    }, [updateSection]);

    const handleItemKeyDown = useCallback((event, section, sectionIndex, item, itemIndex, field = 'text') => {
        if (event.nativeEvent.isComposing) return;

        if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            if (type === 'workout' && field === 'text') {
                focusItemField(item.key, 'sets');
                return;
            }
            if (type === 'workout' && field === 'sets') {
                focusItemField(item.key, 'reps');
                return;
            }
            const empty = !String(item.text || '').trim() && !String(item.sets || '').trim() && !String(item.reps || '').trim();
            if (empty) return;
            addItem(sectionIndex, itemIndex);
            return;
        }

        if (event.key !== 'Backspace') return;
        const atStart = event.currentTarget.selectionStart === 0 && event.currentTarget.selectionEnd === 0;
        if (!atStart || field !== 'text') return;
        const empty = !String(item.text || '').trim()
            && !String(item.sets || '').trim()
            && !String(item.reps || '').trim()
            && !(item.subItems || []).some(subItem => String(subItem.text || '').trim());
        if (!empty || section.items.length <= 1) return;

        event.preventDefault();
        const neighbor = section.items[itemIndex - 1] || section.items[itemIndex + 1];
        removeItem(sectionIndex, itemIndex);
        if (neighbor) focusItemField(neighbor.key);
    }, [addItem, focusItemField, removeItem, type]);

    const moveItem = useCallback((sectionIndex, itemIndex, direction) => {
        updateSection(sectionIndex, section => ({
            ...section,
            items: moveInArray(section.items, itemIndex, itemIndex + direction)
        }));
    }, [updateSection]);

    const updateSubItem = useCallback((sectionIndex, itemIndex, subItemIndex, value) => {
        updateSection(sectionIndex, section => ({
            ...section,
            items: section.items.map((item, index) => index === itemIndex ? {
                ...item,
                subItems: (item.subItems || []).map((subItem, subIndex) => subIndex === subItemIndex ? { ...subItem, text: value } : subItem)
            } : item)
        }));
    }, [updateSection]);

    const addSubItem = useCallback((sectionIndex, itemIndex) => {
        const subItem = { key: `sub-item-${Date.now()}-${sectionIndex}-${itemIndex}`, text: '' };
        updateSection(sectionIndex, section => ({
            ...section,
            items: section.items.map((item, index) => index === itemIndex ? {
                ...item,
                subItems: [...(item.subItems || []), subItem]
            } : item)
        }));
        requestAnimationFrame(() => document.querySelector(`[data-sub-item="${sectionIndex}-${itemIndex}-new"]`)?.focus());
    }, [updateSection]);

    const removeSubItem = useCallback((sectionIndex, itemIndex, subItemIndex) => {
        updateSection(sectionIndex, section => ({
            ...section,
            items: section.items.map((item, index) => index === itemIndex ? {
                ...item,
                subItems: (item.subItems || []).filter((_, subIndex) => subIndex !== subItemIndex)
            } : item)
        }));
    }, [updateSection]);

    const addSection = useCallback(() => {
        markChanged(current => ({ ...current, sections: [...current.sections, createSection('', [''], type)] }));
        requestAnimationFrame(() => document.querySelector('[data-new-section="true"]')?.focus());
    }, [markChanged, type]);

    const removeSection = useCallback((sectionIndex) => {
        markChanged(current => ({
            ...current,
            sections: current.sections.filter((_, index) => index !== sectionIndex)
        }));
    }, [markChanged]);

    const handleRemoveSection = useCallback(async (sectionIndex) => {
        const confirmed = await confirmDialog(type === 'diet' ? 'Måltidet og alt innholdet i det blir fjernet.' : 'Seksjonen og alt innholdet i den blir fjernet.', {
            title: type === 'diet' ? 'Slett måltid?' : 'Slett seksjon?',
            confirmText: 'Slett',
            destructive: true
        });
        if (!confirmed) return;
        removeSection(sectionIndex);
    }, [confirmDialog, removeSection, type]);

    const moveSection = useCallback((sectionIndex, direction) => {
        markChanged(current => ({
            ...current,
            sections: moveInArray(current.sections, sectionIndex, sectionIndex + direction)
        }));
    }, [markChanged]);

    const planHasContent = useCallback((plan) => (
        (plan?.sections || []).some(section => (
            String(section.title || '').trim()
            || (section.items || []).some(item => String(item.text || '').trim() || String(item.sets || '').trim() || String(item.reps || '').trim())
        ))
    ), []);

    const insertTemplate = useCallback(async () => {
        if (planHasContent(draft)) {
            const confirmed = await confirmDialog('Forslaget erstatter planen som ligger i editoren.', {
                title: 'Erstatt planen?',
                confirmText: 'Bruk forslag',
                destructive: true
            });
            if (!confirmed) return;
        }
        markChanged(getPlanTemplate(type));
    }, [confirmDialog, draft, markChanged, planHasContent, type]);

    const handleExportText = useCallback(() => {
        const text = serializePlanAsPlainText(isEditing ? draft : parsedPlan);
        if (!text) return;

        const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = type === 'workout' ? 'treningsplan.txt' : 'matplan.txt';
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
    }, [draft, isEditing, parsedPlan, type]);

    const handleOpenTextImport = useCallback(() => {
        setImportText('');
        setImportError('');
        setShowTextImport(true);
    }, []);

    const handleCloseTextImport = useCallback(() => {
        setShowTextImport(false);
        setImportText('');
        setImportError('');
    }, []);

    const handleImportFile = useCallback(async (event) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) return;
        setImportText(await file.text());
        setImportError('');
        setShowTextImport(true);
    }, []);

    const handleApplyTextImport = useCallback(() => {
        const importedPlan = parsePlainTextPlan(importText, type);
        if (!importedPlan.sections.length || importedPlan.sections.every(section => section.items.length === 0)) {
            setImportError(type === 'workout' ? 'Lim inn en treningsplan med minst én øvelse.' : 'Lim inn en matplan med minst én matvare.');
            return;
        }
        markChanged(importedPlan);
        handleCloseTextImport();
    }, [handleCloseTextImport, importText, markChanged, type]);

    useEffect(() => {
        if (!isEditing || isReadOnly) return;
        const onKeyDown = (event) => {
            if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 's') return;
            event.preventDefault();
            if (saveState === 'dirty' && !isSaving) handleSave();
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [handleSave, isEditing, isReadOnly, isSaving, saveState]);

    const displayPlan = isEditing ? draft : parsedPlan;

    return (
        <div className={`space-y-5 stagger-children ${isEditing && !isReadOnly ? 'pb-52 duo:pb-24' : 'pb-32 duo:pb-8'}`}>
            <Card>
                <div className="plan-heading flex flex-wrap justify-between items-center gap-3 rounded-t-xl p-4 sm:p-5 border-b border-surface-100 bg-white">
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                        <div className="hidden sm:flex w-10 h-10 shrink-0 rounded-lg bg-surface-100 items-center justify-center text-ink-muted">
                            <Icon size={20} />
                        </div>
                        <div className="min-w-0 flex-1">
                            <h2 className="truncate text-[1.05rem] font-semibold" title={heading || title}>{heading || title}</h2>
                            {!isReadOnly && isEditing && (
                                <p className="section-label mt-0.5">
                                    {saveState === 'saving' ? 'Lagrer endringer…' : saveState === 'dirty' ? 'Ulagrede endringer' : type === 'diet' ? 'Rediger måltider og matvarer' : 'Rediger seksjoner og punkter'}
                                </p>
                            )}
                        </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                        {!isEditing && parsedPlan.sections.length > 0 && (
                            <Button aria-label={`Eksporter ${title.toLowerCase()} som tekstfil`} title={`Eksporter ${title.toLowerCase()} som tekstfil`} variant="ghost" size="sm" onClick={handleExportText} className="px-2 sm:px-3">
                                <DownloadSimple size={16} /> <span className="hidden sm:inline">Eksporter</span>
                            </Button>
                        )}
                        {!isReadOnly && !isEditing && (
                            <Button aria-label="Rediger" title="Rediger" variant="secondary" size="sm" onClick={handleStartEditing}>
                                <PencilSimple size={16} /> <span className="hidden sm:inline">Rediger</span>
                            </Button>
                        )}
                        {headerActions}
                    </div>
                </div>
                {headerExtra}

                {isEditing && !isReadOnly && (
                    <div className="plan-tools border-b border-surface-100 bg-white">
                        <button type="button" className="plan-tools-toggle hidden min-h-11 w-full items-center justify-between px-4 text-sm font-medium"
                            aria-expanded={showTools} onClick={() => setShowTools(value => !value)}>
                            Import, eksport og forslag
                            <span aria-hidden="true">{showTools ? '−' : '+'}</span>
                        </button>
                        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
                            <div>
                                <p className="text-sm text-ink-muted">{editorHint}</p>
                            </div>
                            <div className="flex flex-wrap gap-2">
                                <input ref={importFileRef} type="file" accept="text/plain,.txt" className="hidden" onChange={handleImportFile} />
                                <Button variant="ghost" size="sm" onClick={handleExportText} disabled={draft.sections.length === 0}>
                                    <DownloadSimple size={16} /> Eksporter
                                </Button>
                                <Button variant="secondary" size="sm" onClick={handleOpenTextImport}>
                                    <UploadSimple size={16} /> Importer tekst
                                </Button>
                                <Button variant="secondary" size="sm" onClick={insertTemplate}>
                                    <FileText size={16} /> Bruk forslag
                                </Button>
                            </div>
                        </div>
                    </div>
                )}

                {isEditing && !isReadOnly && showTextImport && (
                    <div className="border-b border-surface-100 bg-surface-50 p-4 sm:p-5">
                        <div className="mb-3 flex flex-col items-start justify-between gap-3 sm:flex-row sm:gap-4">
                            <div>
                                <h3 className="text-base font-semibold text-ink">Importer {title.toLowerCase()} fra tekst</h3>
                                <p className="mt-1 text-sm text-ink-muted">
                                    {type === 'workout'
                                        ? 'Bruk hakeparenteser rundt dager, og skriv øvelser som «Knebøy: 4 × 6».'
                                        : 'Bruk hakeparenteser rundt måltider, én matvare per linje og innrykk for valg.'}
                                </p>
                            </div>
                            <Button variant="ghost" size="sm" onClick={() => importFileRef.current?.click()} className="shrink-0 whitespace-nowrap">
                                Velg .txt-fil
                            </Button>
                        </div>
                        <TextArea
                            id={`${type}-plan-import`}
                            value={importText}
                            onChange={event => {
                                setImportText(event.target.value);
                                setImportError('');
                            }}
                            rows={10}
                            inputClassName="!resize-y !text-sm leading-6"
                            error={importError}
                            placeholder={type === 'workout'
                                ? '[Dag 1 – Underkropp]\nKnebøy: 4 × 6\nRumensk markløft: 3 × 8\n\n[Dag 2 – Overkropp]\nBenkpress: 4 × 6'
                                : '[Frokost]\nHavregrøt\n  - med bær\n  - med banan\nKaffe eller vann\n\n[Lunsj]\nKylling, ris og grønnsaker'}
                            aria-label={`${title} i ren tekst`}
                        />
                        <p className="mt-2 text-xs text-ink-muted">Importen erstatter innholdet i editoren. Endringen lagres først når du trykker «Lagre».</p>
                        <div className="mt-4 flex justify-end gap-2">
                            <Button variant="ghost" size="sm" onClick={handleCloseTextImport}>Avbryt</Button>
                            <Button size="sm" onClick={handleApplyTextImport} disabled={!importText.trim()}>
                                <UploadSimple size={16} /> Bruk teksten
                            </Button>
                        </div>
                    </div>
                )}

                <div className="p-4 sm:p-5" {...panelProps}>
                    {displayPlan.sections.length === 0 ? (
                        (() => {
                            const isAthleteEmpty = isReadOnly && !isArchived;
                            const emptyTitle = isAthleteEmpty
                                ? (type === 'diet' ? 'Matplanen kommer' : 'Treningsplanen kommer')
                                : 'Ingen plan ennå';
                            const emptyDescription = isAthleteEmpty
                                ? 'Coachen lager den til deg. Du får et varsel når den er klar.'
                                : (isReadOnly ? 'Planen vises her når coachen har lagt den inn.' : 'Start med et forslag, eller bygg planen fra bunnen.');
                            const emptyAction = isEditing && !isReadOnly ? (
                                <div className="flex flex-wrap justify-center gap-2">
                                    <Button variant="secondary" onClick={insertTemplate}><FileText size={17} /> Bruk forslag</Button>
                                    <Button onClick={addSection}><Plus size={17} /> {type === 'diet' ? 'Nytt måltid' : 'Ny seksjon'}</Button>
                                </div>
                            ) : isAthleteEmpty && canEnableNotifications && onEnableNotifications ? (
                                <Button variant="primary" size="md" className="whitespace-nowrap" disabled={pushBusy} onClick={onEnableNotifications}>
                                    Slå på varsler
                                </Button>
                            ) : null;
                            return (
                                <EmptyState
                                    icon={ListChecks}
                                    title={emptyTitle}
                                    description={emptyDescription}
                                    action={emptyAction}
                                />
                            );
                        })()
                    ) : isEditing && !isReadOnly ? (
                        <div className="plan-editor space-y-8">
                            {displayPlan.sections.map((section, sectionIndex) => (
                                <div key={section.key} data-section={sectionIndex}>
                                    <div className="section-heading mb-4">
                                        <div className="mb-2 flex items-center justify-between gap-3">
                                            <span className="section-label tabular-nums">{type === 'diet' ? 'Måltid' : 'Seksjon'} {String(sectionIndex + 1).padStart(2, '0')}</span>
                                            <RowMenu
                                                label={`Handlinger for ${type === 'diet' ? 'måltid' : 'seksjon'} ${sectionIndex + 1}`}
                                                items={[
                                                    { label: 'Flytt opp', icon: <ArrowUp size={15} />, disabled: sectionIndex === 0, onClick: () => moveSection(sectionIndex, -1) },
                                                    { label: 'Flytt ned', icon: <ArrowDown size={15} />, disabled: sectionIndex === displayPlan.sections.length - 1, onClick: () => moveSection(sectionIndex, 1) },
                                                    { label: type === 'diet' ? 'Slett måltid' : 'Slett seksjon', icon: <Trash size={15} />, tone: 'danger', onClick: () => handleRemoveSection(sectionIndex) }
                                                ]}
                                            />
                                        </div>
                                        <label className="sr-only" htmlFor={`plan-section-${section.key}`}>{type === 'diet' ? 'Måltidsnavn' : 'Seksjonsnavn'}</label>
                                        <input
                                            id={`plan-section-${section.key}`}
                                            data-new-section={sectionIndex === displayPlan.sections.length - 1 ? 'true' : undefined}
                                            value={section.title}
                                            onChange={event => updateSection(sectionIndex, current => ({ ...current, title: event.target.value }))}
                                            className="w-full border-0 border-b border-surface-300 bg-transparent px-0 py-2 text-[1.05rem] font-semibold leading-tight outline-none focus:border-accent focus:ring-0"
                                            placeholder={type === 'diet' ? 'For eksempel: Frokost' : 'For eksempel: Dag 1 – Underkropp'}
                                        />
                                    </div>

                                    <div>
                                        {type === 'workout' && section.items.length > 0 && (
                                            <div className="hidden sm:grid gap-2 rounded-lg bg-surface-50 px-3 py-2 sm:grid-cols-[minmax(0,1fr)_4.5rem_6.5rem_2.5rem]">
                                                <span className="section-label">Øvelse</span>
                                                <span className="section-label text-center">Sett</span>
                                                <span className="section-label text-center">Reps</span>
                                                <span className="sr-only">Handlinger</span>
                                            </div>
                                        )}
                                        {type === 'diet' && section.items.length > 0 && (
                                            <div className="food-row grid grid-cols-[1.5rem_minmax(0,1fr)_2.75rem] sm:grid-cols-[1.5rem_minmax(0,1fr)_2.5rem] gap-2 rounded-lg bg-surface-50 px-3 py-2">
                                                <span className="section-label text-center">Nr.</span>
                                                <span className="section-label">Matvare / mengde</span>
                                                <span className="sr-only">Handlinger</span>
                                            </div>
                                        )}
                                        {section.items.map((item, itemIndex) => (
                                            type === 'workout' ? (
                                                <div key={item.key} className="border-b border-surface-100 py-3 last:border-b-0 sm:border-0 sm:px-3 sm:py-1.5">
                                                    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.75rem] items-start gap-2 sm:grid-cols-[minmax(0,1fr)_4.5rem_6.5rem_2.5rem]">
                                                        <AutoGrowTextarea
                                                            aria-label={`Øvelse ${itemIndex + 1}`}
                                                            data-item-key={item.key}
                                                            data-item-field="text"
                                                            value={item.text}
                                                            onChange={event => updateItem(sectionIndex, itemIndex, 'text', event.target.value)}
                                                            onKeyDown={event => handleItemKeyDown(event, section, sectionIndex, item, itemIndex, 'text')}
                                                            className="col-span-2 min-h-11 min-w-0 w-full sm:col-span-1 resize-none overflow-hidden rounded-lg border border-surface-200 bg-white px-3 py-2 text-sm leading-6 outline-none placeholder:text-ink-faint focus:border-accent focus:ring-2 focus:ring-accent"
                                                            placeholder={itemPlaceholder}
                                                        />
                                                        <label className="min-w-0">
                                                            <span className="mb-1 block text-xs text-ink-muted sm:hidden">Sett</span>
                                                            <input
                                                                aria-label={`Sett for øvelse ${itemIndex + 1}`}
                                                                data-item-key={item.key}
                                                                data-item-field="sets"
                                                                value={item.sets || ''}
                                                                onChange={event => updateItem(sectionIndex, itemIndex, 'sets', event.target.value)}
                                                                onKeyDown={event => handleItemKeyDown(event, section, sectionIndex, item, itemIndex, 'sets')}
                                                                inputMode="numeric"
                                                                className="h-11 min-w-0 w-full rounded-lg border border-surface-200 bg-white px-2 text-center text-sm font-semibold tabular-nums outline-none focus:border-accent focus:ring-2 focus:ring-accent"
                                                                placeholder="3"
                                                            />
                                                        </label>
                                                        <label className="min-w-0">
                                                            <span className="mb-1 block text-xs text-ink-muted sm:hidden">Reps</span>
                                                            <input
                                                                aria-label={`Reps for øvelse ${itemIndex + 1}`}
                                                                data-item-key={item.key}
                                                                data-item-field="reps"
                                                                value={item.reps || ''}
                                                                onChange={event => updateItem(sectionIndex, itemIndex, 'reps', event.target.value)}
                                                                onKeyDown={event => handleItemKeyDown(event, section, sectionIndex, item, itemIndex, 'reps')}
                                                                inputMode="text"
                                                                className="h-11 min-w-0 w-full rounded-lg border border-surface-200 bg-white px-2 text-center text-sm font-semibold tabular-nums outline-none focus:border-accent focus:ring-2 focus:ring-accent"
                                                                placeholder="8–10"
                                                            />
                                                        </label>
                                                        <div className="col-start-3 row-start-1 flex h-11 items-center justify-end sm:col-start-auto sm:row-start-auto">
                                                            <RowMenu
                                                                label={`Handlinger for øvelse ${itemIndex + 1}`}
                                                                items={[
                                                                    { label: 'Flytt opp', icon: <ArrowUp size={15} />, disabled: itemIndex === 0, onClick: () => moveItem(sectionIndex, itemIndex, -1) },
                                                                    { label: 'Flytt ned', icon: <ArrowDown size={15} />, disabled: itemIndex === section.items.length - 1, onClick: () => moveItem(sectionIndex, itemIndex, 1) },
                                                                    { label: 'Slett øvelse', icon: <Trash size={15} />, tone: 'danger', onClick: () => removeItem(sectionIndex, itemIndex) }
                                                                ]}
                                                            />
                                                        </div>
                                                    </div>
                                                </div>
                                            ) : (
                                                <div key={item.key} className="border-b border-surface-100 py-2 sm:px-3 last:border-b-0">
                                                    <div className="food-row grid grid-cols-[1.5rem_minmax(0,1fr)_2.75rem] sm:grid-cols-[1.5rem_minmax(0,1fr)_2.5rem] items-start gap-2">
                                                        <span className="flex h-10 items-center justify-center text-xs tabular-nums text-ink-faint">{String(itemIndex + 1).padStart(2, '0')}</span>
                                                        <AutoGrowTextarea
                                                            aria-label={`Matvare ${itemIndex + 1}`}
                                                            data-item-key={item.key}
                                                            data-item-field="text"
                                                            value={item.text}
                                                            onChange={event => updateItem(sectionIndex, itemIndex, 'text', event.target.value)}
                                                            onKeyDown={event => handleItemKeyDown(event, section, sectionIndex, item, itemIndex, 'text')}
                                                            className="min-h-[2.5rem] w-full min-w-0 resize-none overflow-hidden rounded-lg border border-surface-200 bg-white px-3 py-2 text-sm leading-6 outline-none placeholder:text-ink-faint focus:border-accent focus:ring-2 focus:ring-accent"
                                                            placeholder={itemPlaceholder}
                                                        />
                                                        <RowMenu
                                                            label={`Handlinger for matvare ${itemIndex + 1}`}
                                                            items={[
                                                                { label: 'Legg til valg', icon: <ArrowBendDownRight size={15} />, onClick: () => addSubItem(sectionIndex, itemIndex) },
                                                                { label: 'Flytt opp', icon: <ArrowUp size={15} />, disabled: itemIndex === 0, onClick: () => moveItem(sectionIndex, itemIndex, -1) },
                                                                { label: 'Flytt ned', icon: <ArrowDown size={15} />, disabled: itemIndex === section.items.length - 1, onClick: () => moveItem(sectionIndex, itemIndex, 1) },
                                                                { label: 'Slett matvare', icon: <Trash size={15} />, tone: 'danger', onClick: () => removeItem(sectionIndex, itemIndex) }
                                                            ]}
                                                        />
                                                    </div>

                                                    {(item.subItems || []).map((subItem, subItemIndex) => (
                                                        <div key={subItem.key} className="food-choice ml-2 mt-2 flex items-start gap-2 border-l border-surface-200 pl-2 sm:ml-8 sm:pl-3">
                                                            <ArrowBendDownRight className="mt-3 shrink-0 text-ink-faint" size={13} />
                                                            <AutoGrowTextarea
                                                                aria-label={`Valg ${subItemIndex + 1} for matvare ${itemIndex + 1}`}
                                                                data-sub-item={subItemIndex === (item.subItems || []).length - 1 ? `${sectionIndex}-${itemIndex}-new` : undefined}
                                                                value={subItem.text}
                                                                onChange={event => updateSubItem(sectionIndex, itemIndex, subItemIndex, event.target.value)}
                                                                onKeyDown={event => {
                                                                    if (event.nativeEvent.isComposing) return;
                                                                    if (event.key === 'Enter' && !event.shiftKey) {
                                                                        event.preventDefault();
                                                                        addSubItem(sectionIndex, itemIndex);
                                                                        return;
                                                                    }
                                                                    if (
                                                                        event.key === 'Backspace'
                                                                        && !String(subItem.text || '').trim()
                                                                        && event.currentTarget.selectionStart === 0
                                                                        && event.currentTarget.selectionEnd === 0
                                                                    ) {
                                                                        event.preventDefault();
                                                                        removeSubItem(sectionIndex, itemIndex, subItemIndex);
                                                                    }
                                                                }}
                                                                className="min-h-[2.5rem] min-w-0 flex-1 resize-none overflow-hidden rounded-lg border border-surface-200 bg-surface-50 px-3 py-2 text-sm leading-6 text-ink-muted outline-none placeholder:text-ink-faint focus:border-accent focus:ring-2 focus:ring-accent"
                                                                placeholder="For eksempel: 100 g bær eller 1 banan"
                                                            />
                                                            <SmallIconButton
                                                                compact
                                                                label="Slett valget"
                                                                tone="danger"
                                                                onClick={() => removeSubItem(sectionIndex, itemIndex, subItemIndex)}
                                                            >
                                                                <Trash size={13} />
                                                            </SmallIconButton>
                                                        </div>
                                                    ))}

                                                    <button
                                                        type="button"
                                                        onClick={() => addSubItem(sectionIndex, itemIndex)}
                                                        className="ml-2 sm:ml-8 mt-1 inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-ink-muted hover:bg-surface-100 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                                                    >
                                                        <ArrowBendDownRight size={13} /> Legg til valg
                                                    </button>
                                                </div>
                                            )
                                        ))}
                                        <Button variant="ghost" size="sm" onClick={() => addItem(sectionIndex)} className="mt-2">
                                            <Plus size={16} /> {type === 'workout' ? 'Legg til øvelse' : 'Legg til matvare'}
                                        </Button>
                                    </div>
                                </div>
                            ))}

                            <Button variant="secondary" onClick={addSection} className="w-full border border-dashed border-surface-300 bg-transparent py-3 shadow-none">
                                <Plus size={17} /> {type === 'diet' ? 'Legg til måltid' : 'Legg til seksjon'}
                            </Button>
                        </div>
                    ) : (
                        <div data-plan-type={type} className="plan-sections space-y-4" data-testid="plan-sections">
                            {displayPlan.sections.map(section => (
                                <section key={section.key} className="min-w-0" data-testid="plan-section">
                                    {section.title && (
                                        <h3 className="min-w-0 break-words text-[1.08rem] font-semibold leading-tight text-ink">{section.title}</h3>
                                    )}
                                    {section.items.length > 0 && (
                                        type === 'workout' && section.items.some(item => item.sets || item.reps) ? (
                                            <div className={`${section.title ? 'mt-2' : ''} min-w-0`}>
                                                <div className="exercise-row grid min-w-0 grid-cols-[minmax(0,1fr)_3.75rem_5rem] gap-2 rounded-lg bg-surface-50 px-3 py-2 sm:grid-cols-[minmax(0,1fr)_4.5rem_6.5rem]">
                                                    <span className="section-label min-w-0">Øvelse</span>
                                                    <span className="section-label text-center">Sett</span>
                                                    <span className="section-label text-center">Reps</span>
                                                </div>
                                                <ul className="divide-y divide-surface-100">
                                                    {section.items.map(item => (
                                                        <li key={item.key} className="exercise-row grid min-w-0 grid-cols-[minmax(0,1fr)_3.75rem_5rem] items-center gap-2 px-3 py-2 text-sm leading-5 text-ink/85 sm:grid-cols-[minmax(0,1fr)_4.5rem_6.5rem]">
                                                            <span className="min-w-0 break-words whitespace-pre-wrap font-medium" data-testid="plan-exercise-name">
                                                                <ExerciseName text={item.text} />
                                                            </span>
                                                            <span className="exercise-sets text-center font-semibold tabular-nums text-ink">{item.sets || '—'}</span>
                                                            <span className="min-w-0 break-words text-center font-semibold tabular-nums leading-5 text-ink">{item.reps || '—'}</span>
                                                        </li>
                                                    ))}
                                                </ul>
                                            </div>
                                        ) : (
                                            <ul className={`${section.title ? 'mt-1.5' : ''} space-y-0`}>
                                                {section.items.map(item => (
                                                    <li key={item.key} className="px-1 py-0.5 text-sm leading-5 text-ink/80">
                                                        <div className="min-w-0 break-words whitespace-pre-wrap">{item.text}</div>
                                                        {(item.subItems || []).length > 0 && (
                                                            <ul className="ml-4 mt-0.5 space-y-0 border-l border-surface-200 pl-2.5">
                                                                {item.subItems.map(subItem => (
                                                                    <li key={subItem.key} className="flex min-w-0 items-start gap-1.5 py-0 text-[0.82rem] leading-5 text-ink-muted">
                                                                        <span className="text-ink-faint">–</span>
                                                                        <span className="min-w-0 break-words whitespace-pre-wrap">{subItem.text}</span>
                                                                    </li>
                                                                ))}
                                                            </ul>
                                                        )}
                                                    </li>
                                                ))}
                                            </ul>
                                        )
                                    )}
                                </section>
                            ))}
                        </div>
                    )}
                </div>
            </Card>

            {isEditing && !isReadOnly && (
                <div
                    className="plan-save-bar editor-save fixed inset-x-0 z-40 border-t border-surface-200/80 bg-surface-50/95 backdrop-blur-xl"
                    style={{ bottom: 'calc(4.35rem + env(safe-area-inset-bottom, 0px))' }}
                >
                    <div className="header-inner mx-auto flex items-center gap-2 py-2.5">
                        <p className="min-w-0 flex-1 truncate text-sm text-ink-muted">
                            {saveState === 'saving' ? 'Lagrer endringer…' : saveState === 'dirty' ? 'Ulagrede endringer' : saveState === 'saved' ? 'Lagret' : 'Redigerer'}
                        </p>
                        <Button variant="ghost" size="sm" onClick={handleRequestCancel} disabled={isSaving}>
                            Avbryt
                        </Button>
                        <Button variant="primary" size="sm" onClick={handleSave} disabled={!canSave}>
                            {isSaving ? <CircleNotch size={16} className="animate-spin" /> : <Check size={16} />}
                            {isSaving ? 'Lagrer' : 'Lagre'}
                        </Button>
                    </div>
                </div>
            )}
        </div>
    );
});

export default PlanSection;
