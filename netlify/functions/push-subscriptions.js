const { neon } = require('@neondatabase/serverless');
const { requireAuth } = require('./auth-middleware');
const { getHeader, parseJsonBody } = require('./http-utils');
const { normalizeEndpoint, normalizeSubscription } = require('./push-delivery');

const ALLOWED_ROLES = new Set(['coach', 'athlete']);

const createHandler = (sql) => async (event) => {
  const authResult = requireAuth(event);
  if (!authResult.success) {
    return { statusCode: authResult.statusCode, body: authResult.body };
  }

  if (!ALLOWED_ROLES.has(authResult.role)) {
    return {
      statusCode: 403,
      body: JSON.stringify({ error: 'Ingen tilgang til push-varsler.' })
    };
  }

  try {
    if (event.httpMethod === 'POST') {
      if (authResult.role === 'athlete') {
        const userRows = await sql`
          SELECT role, is_archived
          FROM users
          WHERE id = ${authResult.userId}
          LIMIT 1
        `;
        const user = userRows[0];
        if (!user || user.role !== 'athlete' || user.is_archived) {
          return {
            statusCode: 403,
            body: JSON.stringify({ error: 'Kontoen kan ikke aktivere push-varsler.' })
          };
        }
      }

      const parsedBody = parseJsonBody(event);
      if (!parsedBody.ok) return parsedBody.response;
      const subscription = normalizeSubscription(
        parsedBody.data.subscription || parsedBody.data,
        parsedBody.data.platform
      );
      if (!subscription) {
        return { statusCode: 400, body: JSON.stringify({ error: 'Ugyldig push-abonnement' }) };
      }

      await sql`
        INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, platform, user_agent, updated_at)
        VALUES (
          ${authResult.userId},
          ${subscription.endpoint},
          ${subscription.p256dh},
          ${subscription.auth},
          ${subscription.platform},
          ${getHeader(event, 'user-agent') || null},
          NOW()
        )
        ON CONFLICT (endpoint)
        DO UPDATE SET
          user_id = EXCLUDED.user_id,
          p256dh = EXCLUDED.p256dh,
          auth = EXCLUDED.auth,
          platform = EXCLUDED.platform,
          user_agent = EXCLUDED.user_agent,
          updated_at = NOW()
      `;

      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ success: true, platform: subscription.platform })
      };
    }

    if (event.httpMethod === 'DELETE') {
      const parsedBody = parseJsonBody(event, { allowEmpty: true });
      if (!parsedBody.ok) return parsedBody.response;
      const endpoint = normalizeEndpoint(parsedBody.data.endpoint);
      if (!endpoint) {
        return { statusCode: 400, body: JSON.stringify({ error: 'Ugyldig eller manglende endpoint' }) };
      }

      if (parsedBody.data.release === true) {
        await sql`
          DELETE FROM push_subscriptions
          WHERE endpoint = ${endpoint}
        `;
      } else {
        await sql`
          DELETE FROM push_subscriptions
          WHERE user_id = ${authResult.userId} AND endpoint = ${endpoint}
        `;
      }

      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ success: true })
      };
    }

    return { statusCode: 405, body: JSON.stringify({ error: 'Metode ikke tillatt' }) };
  } catch (error) {
    console.error('push-subscriptions error:', error);
    return { statusCode: 500, body: JSON.stringify({ error: 'Serverfeil' }) };
  }
};

if (!process.env.NETLIFY_DATABASE_URL) {
  throw new Error('NETLIFY_DATABASE_URL miljøvariabel er ikke satt');
}

const sql = neon(process.env.NETLIFY_DATABASE_URL);

exports.createHandler = createHandler;
exports.handler = createHandler(sql);
