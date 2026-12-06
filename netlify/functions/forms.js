// Receives the public forms that Netlify Forms used to capture
// (POST / with form-name, urlencoded). server.mjs routes them here.
const { neon } = require('@neondatabase/serverless');
const { jsonResponse } = require('./http-utils');
const { sendCoachApnsAlert } = require('./push-delivery');

const sql = neon(process.env.NETLIFY_DATABASE_URL);

// Field lists match what Netlify recorded for each form.
const FORMS = {
  'coaching-application': {
    fields: ['name', 'email', 'phone', 'instagram', 'goal', 'why-now'],
    notificationTitle: 'Ny coachingsøknad'
  },
  kundeoppstart: {
    fields: [
      'subject', 'name', 'email', 'phone', 'age', 'height', 'weight', 'training-location',
      'training-goals', 'training-days', 'current-activity', 'current-diet', 'other-information',
      'front-photo-url', 'side-photo-url', 'back-photo-url', 'consent'
    ],
    notificationTitle: 'Ny kundeoppstart'
  }
};
const MAX_FIELD_LENGTH = 5000;

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return jsonResponse(405, { error: 'Metoden er ikke tillatt' }, { Allow: 'POST' });
  }

  const params = new URLSearchParams(event.body || '');
  const formName = params.get('form-name');
  if (!Object.hasOwn(FORMS, formName)) return jsonResponse(404, { error: 'Ukjent skjema' });

  // Honeypot: bots fill the hidden field. Answer like a success so they move on.
  if (params.get('bot-field')) return jsonResponse(200, { ok: true });

  const { fields, notificationTitle } = FORMS[formName];
  const data = {};
  for (const field of fields) {
    const value = params.get(field);
    if (value) data[field] = value.slice(0, MAX_FIELD_LENGTH);
  }
  if (!data.name || !data.email) {
    return jsonResponse(400, { error: 'Navn og e-post må fylles ut' });
  }

  try {
    await sql`
      INSERT INTO form_submissions (form_name, data)
      VALUES (${formName}, ${JSON.stringify(data)}::jsonb)
    `;
  } catch (error) {
    console.error('Kunne ikke lagre skjema:', error?.message || 'Ukjent feil');
    return jsonResponse(500, { error: 'Kunne ikke sende inn skjemaet' });
  }

  await sendCoachApnsAlert(sql, {
    title: notificationTitle,
    body: 'Åpne Postkasse i appen for å lese den.',
    url: '/app/'
  });
  return jsonResponse(200, { ok: true }, { 'Cache-Control': 'no-store' });
};
