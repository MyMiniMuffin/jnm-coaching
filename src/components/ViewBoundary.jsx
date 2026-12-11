import React from 'react';
import { WarningCircle } from '@phosphor-icons/react';
import { Button } from './ui';
import { isChunkLoadError } from '../lib/chunkError';

export class ViewErrorBoundary extends React.Component {
    constructor(props) {
        super(props);
        this.state = { hasError: false, isChunkError: false, resetKey: props.resetKey };
    }

    static getDerivedStateFromError(error) {
        return { hasError: true, isChunkError: isChunkLoadError(error) };
    }

    static getDerivedStateFromProps(props, state) {
        if (props.resetKey !== state.resetKey) {
            return { hasError: false, isChunkError: false, resetKey: props.resetKey };
        }
        return null;
    }

    componentDidCatch(error, info) {
        console.error('ViewErrorBoundary fanget feil:', error, info);
    }

    render() {
        if (!this.state.hasError) return this.props.children;

        const { isChunkError } = this.state;

        return (
            <div className="flex flex-col items-center justify-center h-[50vh] text-center px-6">
                <div className="w-16 h-16 bg-error/10 rounded-xl flex items-center justify-center text-error mb-4">
                    <WarningCircle size={32} aria-hidden="true" />
                </div>
                <h2 className="text-xl font-display mb-2">
                    {isChunkError ? 'Appen er oppdatert' : 'Noe gikk galt'}
                </h2>
                <p className="text-ink-muted text-sm mb-4">
                    {isChunkError ? 'Last inn appen på nytt for å fortsette.' : 'Denne visningen ble ikke lastet.'}
                </p>
                <Button
                    size="sm"
                    onClick={isChunkError
                        ? () => window.location.reload()
                        : () => this.setState({ hasError: false, isChunkError: false })}
                >
                    {isChunkError ? 'Last inn på nytt' : 'Prøv igjen'}
                </Button>
            </div>
        );
    }
}

export const ViewSkeleton = ({ tab }) => {
    if (tab === 'gallery') return (
        <div className="space-y-4 animate-pulse">
            <div className="flex gap-2">
                {[1, 2, 3].map(item => <div key={item} className="h-8 w-20 bg-surface-200 rounded-full" />)}
            </div>
            <div className="grid grid-cols-3 sm:grid-cols-4 duo:grid-cols-5 gap-1.5 duo:gap-2">
                {[1, 2, 3, 4, 5, 6].map(item => <div key={item} className="aspect-square bg-surface-200 rounded-xl" />)}
            </div>
        </div>
    );

    if (tab === 'diet' || tab === 'workout') return (
        <div className="animate-pulse">
            <div className="bg-white rounded-xl border border-surface-200 overflow-hidden">
                <div className="p-5 border-b border-surface-100 flex justify-between items-center">
                    <div className="flex items-center gap-3">
                        <div className="w-10 h-10 bg-surface-200 rounded-xl" />
                        <div className="h-6 w-24 bg-surface-200 rounded-lg" />
                    </div>
                    <div className="h-8 w-20 bg-surface-200 rounded-full" />
                </div>
                <div className="p-5 space-y-3">
                    <div className="h-4 bg-surface-200 rounded w-full" />
                    <div className="h-4 bg-surface-200 rounded w-5/6" />
                    <div className="h-4 bg-surface-200 rounded w-4/6" />
                    <div className="h-4 bg-surface-200 rounded w-full" />
                    <div className="h-4 bg-surface-200 rounded w-3/6" />
                </div>
            </div>
        </div>
    );

    if (tab === 'checkin') return (
        <div className="space-y-4 animate-pulse">
            <div className="bg-white rounded-xl border border-surface-200 p-5 space-y-4">
                <div className="h-6 w-32 bg-surface-200 rounded-lg" />
                <div className="h-12 bg-surface-200 rounded-xl" />
                <div className="grid grid-cols-2 gap-4">
                    <div className="h-20 bg-surface-200 rounded-xl" />
                    <div className="h-20 bg-surface-200 rounded-xl" />
                </div>
                <div className="h-12 bg-surface-200 rounded-xl" />
            </div>
        </div>
    );

    return (
        <div className="space-y-4 animate-pulse">
            <div className="h-40 bg-surface-200 rounded-xl" />
            <div className="grid grid-cols-2 gap-4">
                <div className="h-32 bg-surface-200 rounded-xl" />
                <div className="h-32 bg-surface-200 rounded-xl" />
            </div>
            <div className="h-24 bg-surface-200 rounded-xl" />
        </div>
    );
};
