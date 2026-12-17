import React from 'react';
import { createRoot } from 'react-dom/client';
import '../index.css';
import { LegalPage } from './LegalPage';

const isSupport = location.pathname.startsWith('/support');
createRoot(document.getElementById('root')).render(
    <LegalPage isSupport={isSupport} />
);
