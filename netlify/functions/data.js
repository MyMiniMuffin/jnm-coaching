const { neon } = require('@neondatabase/serverless');
const { requireOwnership, rejectStaleSession } = require('./auth-middleware');
const { parseJsonBody } = require('./http-utils');
const {
  runPushWithTimeout,
  sendCoachPushNotifications: deliverCoachPushNotifications,
  syncCoachAppBadge: deliverCoachBadgeSync
} = require('./push-delivery');
const { enqueuePlanPush, isStoredPlanEmpty } = require('./plan-push');

// Sjekk at database-URL er satt
if (!process.env.NETLIFY_DATABASE_URL) {
  throw new Error('NETLIFY_DATABASE_URL miljøvariabel er ikke satt');
}

// Gjenbruk SQL-tilkobling mellom warm invocations
const sql = neon(process.env.NETLIFY_DATABASE_URL);

const sendCoachPushNotifications = (args) => deliverCoachPushNotifications(sql, args);
const syncCoachAppBadge = (unreadTotal) => deliverCoachBadgeSync(sql, unreadTotal);

const countUnreadCheckinsTotal = async () => {
  const unreadResult = await sql`
    SELECT COUNT(*)::integer AS total
    FROM checkins c
    INNER JOIN users u ON u.id = c.user_id
    WHERE c.is_read = false
      AND u.role = 'athlete'
      AND COALESCE(u.is_archived, false) = false
  `;
  return unreadResult[0]?.total ?? 0;
};

const getUnreadCounts = async (userId) => {
  const result = await sql`
    SELECT
      COUNT(*) FILTER (WHERE c.user_id = ${userId})::integer AS count,
      COUNT(*)::integer AS total
    FROM checkins c
    INNER JOIN users u ON u.id = c.user_id
    WHERE c.is_read = false
      AND u.role = 'athlete'
      AND COALESCE(u.is_archived, false) = false
  `;
  return { count: result[0]?.count ?? 0, total: result[0]?.total ?? 0 };
};

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;

/** Avvis datoer som JS Date ruller framover (f.eks. 2023-02-29 → 2023-03-01). */
const isValidCalendarDate = (dateStr) => {
  if (!dateStr || typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return false;
  }
  const [year, month, day] = dateStr.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
};

// Validering av checkin-data
const validateCheckinData = (data, { requireRequiredFields = true } = {}) => {
  const errors = [];
  const requiredFields = ['weight', 'sleep', 'energy', 'accuracy'];

  if (!data || typeof data !== 'object') {
    return ['Mangler rapportdata'];
  }

  if (requireRequiredFields) {
    requiredFields.forEach((field) => {
      if (data[field] === undefined || data[field] === null || data[field] === '') {
        errors.push(`${field} må fylles ut`);
      }
    });
  }
  
  if (data.weight !== undefined) {
    const weight = parseFloat(data.weight);
    if (isNaN(weight) || weight < 20 || weight > 500) {
      errors.push('Vekt må være mellom 20 og 500 kg');
    }
  }
  
  if (data.sleep !== undefined) {
    const sleep = parseInt(data.sleep);
    if (isNaN(sleep) || sleep < 1 || sleep > 10) {
      errors.push('Søvn må være mellom 1 og 10');
    }
  }
  
  if (data.energy !== undefined) {
    const energy = parseInt(data.energy);
    if (isNaN(energy) || energy < 1 || energy > 10) {
      errors.push('Energi må være mellom 1 og 10');
    }
  }
  
  if (data.accuracy !== undefined) {
    const accuracy = parseInt(data.accuracy);
    if (isNaN(accuracy) || accuracy < 1 || accuracy > 10) {
      errors.push('Nøyaktighet må være mellom 1 og 10');
    }
  }

  ['strengthSessions', 'cardioSessions'].forEach((field) => {
    if (data[field] !== undefined) {
      const sessions = parseInt(data[field], 10);
      if (isNaN(sessions) || sessions < 0 || sessions > 7) {
        errors.push('Antall økter må være mellom 0 og 7');
      }
    }
  });

  if (data.comment !== undefined && typeof data.comment !== 'string') {
    errors.push('Kommentar må være tekst');
  }

  if (data.images !== undefined) {
    if (!Array.isArray(data.images)) {
      errors.push('Bilder må være en liste');
    } else if (data.images.length > 10) {
      errors.push('Maks 10 bilder per rapport');
    } else if (data.images.some(url => typeof url !== 'string' || !url.startsWith('https://res.cloudinary.com/'))) {
      errors.push('Ugyldig bilde-URL');
    }
  }
  
  return errors;
};

const formatCheckinRecord = (checkin) => {
  let imageList = [];
  if (checkin.images) {
    try {
      imageList = typeof checkin.images === 'string' ? JSON.parse(checkin.images) : checkin.images;
    } catch (e) {
      console.error('Feil ved parsing av bilder', e);
    }
  } else if (checkin.image_url) {
    imageList = [checkin.image_url];
  }

  const { image_url, ...rest } = checkin;
  return {
    ...rest,
    timestamp: new Date(checkin.timestamp).getTime(),
    images: imageList
  };
};

const getTargetUserState = async (userId) => {
  // Hent alt POST-handlerne trenger om målbrukeren i én spørring (name og
  // current_period_id brukes av new_checkin) for å spare database-rundturer.
  const result = await sql`
    SELECT role, is_archived, name, current_period_id, password_changed_at
    FROM users
    WHERE id = ${userId}
    LIMIT 1
  `;

  return result[0] || null;
};

const COACH_ONLY_TYPES = new Set([
  'plan_update',
  'mark_checkins_read',
  'create_period',
  'end_period',
  'update_period',
  'delete_period',
  'add_gallery_image',
  'delete_gallery_image'
]);

exports.handler = async (event) => {
  try {
    // --- GET: Hent all data ---
    if (event.httpMethod === 'GET') {
      const userId = event.queryStringParameters?.id;

      if (!userId || isNaN(parseInt(userId))) {
        return { statusCode: 400, body: JSON.stringify({ error: 'Ugyldig bruker-ID' }) };
      }

      // Verifiser at bruker har tilgang til denne dataen
      const authResult = requireOwnership(event, userId);
      if (!authResult.success) {
        return { statusCode: authResult.statusCode, body: authResult.body };
      }

      // Kjør alle 4 queries parallelt for å minimere latens
      const [periods, galleryImages, userResult, checkins, sessionUser] = await Promise.all([
        sql`
          SELECT id, name, start_date as "startDate", end_date as "endDate",
                 starting_weight as "startingWeight", goal_weight as "goalWeight",
                 is_active as "isActive", notes
          FROM coaching_periods
          WHERE user_id = ${userId}
          ORDER BY start_date DESC
        `.catch(e => {
          console.log('coaching_periods table may not exist yet:', e.message);
          return [];
        }),
        sql`
          SELECT id, image_url, label, date, weight, created_at as timestamp
          FROM gallery_images
          WHERE user_id = ${userId}
          ORDER BY date ASC, created_at ASC
        `.catch(e => {
          console.log('gallery_images table may not exist yet:', e.message);
          return [];
        }),
        sql`
          SELECT diet_plan, workout_plan, step_goal, total_weeks, start_date, is_paused, paused_at,
                 current_period_id, starting_weight, is_archived
          FROM users
          WHERE id = ${userId}
        `,
        sql`
          SELECT
            id, date, weight, sleep, energy, accuracy,
            strength_sessions as "strengthSessions",
            cardio_sessions as "cardioSessions",
            steps_reached as "stepsReached",
            taken_supplements as "takenSupplements",
            comment, image_url, images, created_at as timestamp,
            period_id as "periodId", is_read as "isRead"
          FROM checkins
          WHERE user_id = ${userId}
          ORDER BY created_at DESC
        `,
        sql`SELECT password_changed_at FROM users WHERE id = ${authResult.userId}`
      ]);

      // Gyldig JWT er ikke nok: brukeren kan være slettet eller ha fått nytt passord.
      const staleSession = rejectStaleSession(authResult, sessionUser[0]);
      if (staleSession) {
        return { statusCode: staleSession.statusCode, body: staleSession.body };
      }

      const user = userResult[0] || {};
      
      const formattedCheckins = checkins.map(formatCheckinRecord);

      return {
        statusCode: 200,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'private, max-age=60, stale-while-revalidate=120'
        },
        body: JSON.stringify({
          dietPlan: user.diet_plan || '',
          workoutPlan: user.workout_plan || '',
          stepGoal: user.step_goal || 10000,
          stepGoalSet: user.step_goal != null,
          totalWeeks: user.total_weeks || 12,
          startDate: user.start_date,
          isPaused: user.is_paused || false,
          pausedAt: user.paused_at,
          currentPeriodId: user.current_period_id,
          startingWeight: user.starting_weight,
          isArchived: Boolean(user.is_archived),
          periods: periods || [],
          checkins: formattedCheckins,
          galleryImages: galleryImages.map(img => {
            // Konverter date til ISO-streng hvis det er et Date-objekt
            let dateStr = img.date;
            if (img.date instanceof Date) {
              dateStr = img.date.toISOString().split('T')[0];
            } else if (img.date && typeof img.date === 'object') {
              // Noen drivere returnerer {value: ...}
              dateStr = new Date(img.date).toISOString().split('T')[0];
            }
            return {
              id: img.id,
              url: img.image_url,
              label: img.label,
              date: dateStr,
              weight: img.weight ? parseFloat(img.weight) : null,
              timestamp: new Date(img.timestamp).getTime()
            };
          })
        })
      };
    }

    // --- POST: Handlinger ---
    if (event.httpMethod === 'POST') {
      const parsedBody = parseJsonBody(event);
      if (!parsedBody.ok) return parsedBody.response;
      const { userId, type, data = {} } = parsedBody.data;

      if (!userId) {
        return { statusCode: 400, body: JSON.stringify({ error: 'Mangler bruker-ID' }) };
      }

      // Verifiser at bruker har tilgang til å endre denne dataen
      const authResult = requireOwnership(event, userId);
      if (!authResult.success) {
        return { statusCode: authResult.statusCode, body: authResult.body };
      }

      const targetUser = await getTargetUserState(userId);
      if (parseInt(authResult.userId, 10) === parseInt(userId, 10)) {
        const staleSession = rejectStaleSession(authResult, targetUser);
        if (staleSession) {
          return { statusCode: staleSession.statusCode, body: staleSession.body };
        }
      }
      if (!targetUser) {
        return { statusCode: 404, body: JSON.stringify({ error: 'Brukeren ble ikke funnet' }) };
      }

      // Alle mutasjoner skal kun gjelde utøvere — aldri en annen coach
      if (targetUser.role !== 'athlete') {
        return {
          statusCode: 403,
          body: JSON.stringify({ error: 'Kan kun endre data for utøvere.' })
        };
      }

      if (targetUser.is_archived) {
        // Arkiverte utøvere kan kun få "mark_checkins_read" fra coach
        const canCoachMarkRead = authResult.role === 'coach' && type === 'mark_checkins_read';
        if (!canCoachMarkRead) {
          return {
            statusCode: 403,
            body: JSON.stringify({ error: 'Kontoen er arkivert og kan ikke endres.' })
          };
        }
      }

      if (COACH_ONLY_TYPES.has(type) && authResult.role !== 'coach') {
        return {
          statusCode: 403,
          body: JSON.stringify({ error: 'Kun coach kan endre planer, runder og galleri.' })
        };
      }

      if (type === 'new_checkin' && (authResult.role !== 'athlete' || parseInt(authResult.userId, 10) !== parseInt(userId, 10))) {
        return {
          statusCode: 403,
          body: JSON.stringify({ error: 'Kun utøveren selv kan sende inn rapport.' })
        };
      }

      if (type === 'plan_update') {
        // PAUSE/RESUME: WHERE-klausuler gjør operasjonene idempotente under concurrent requests
        if (data.action === 'pause') {
          const now = new Date().toISOString();
          const updated = await sql`
            UPDATE users SET is_paused = true, paused_at = ${now}
            WHERE id = ${userId} AND COALESCE(is_paused, false) = false
            RETURNING start_date AS "startDate", is_paused AS "isPaused", paused_at AS "pausedAt"
          `;
          if (updated[0]) {
            return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ success: true, ...updated[0] }) };
          }
          const current = await sql`
            SELECT start_date AS "startDate", is_paused AS "isPaused", paused_at AS "pausedAt"
            FROM users WHERE id = ${userId}
          `;
          return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ success: true, ...current[0] }) };
        } else if (data.action === 'resume') {
          // Én atomisk UPDATE: forskyv start_date med pause-varighet bare hvis fortsatt pauset
          const updated = await sql`
            UPDATE users SET
              start_date = CASE
                WHEN paused_at IS NOT NULL AND start_date IS NOT NULL
                THEN start_date + (NOW() - paused_at)
                ELSE start_date
              END,
              is_paused = false,
              paused_at = NULL
            WHERE id = ${userId} AND COALESCE(is_paused, false) = true
            RETURNING start_date AS "startDate", is_paused AS "isPaused", paused_at AS "pausedAt"
          `;
          if (updated[0]) {
            return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ success: true, ...updated[0] }) };
          }
          const current = await sql`
            SELECT start_date AS "startDate", is_paused AS "isPaused", paused_at AS "pausedAt"
            FROM users WHERE id = ${userId}
          `;
          return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ success: true, ...current[0] }) };
        } else {
          // Vanlige plan-oppdateringer (ikke pause/resume)
          const updates = {};

          // Lengdebegrensning på tekstfelt
          const MAX_PLANS_LENGTH = 200000;
          if (data.dietPlan !== undefined) {
            if (typeof data.dietPlan === 'string' && data.dietPlan.length > MAX_PLANS_LENGTH) {
              return { statusCode: 400, body: JSON.stringify({ error: 'Dietter er for lange (maks 200 000 tegn)' }) };
            }
            updates.diet_plan = data.dietPlan;
          }
          if (data.workoutPlan !== undefined) {
            if (typeof data.workoutPlan === 'string' && data.workoutPlan.length > MAX_PLANS_LENGTH) {
              return { statusCode: 400, body: JSON.stringify({ error: 'Treningsplaner er for lange (maks 200 000 tegn)' }) };
            }
            updates.workout_plan = data.workoutPlan;
          }
          if (data.stepGoal !== undefined) {
            const stepGoal = parseInt(data.stepGoal);
            if (isNaN(stepGoal) || stepGoal < 1000 || stepGoal > 100000) {
              return { statusCode: 400, body: JSON.stringify({ error: 'Skrittmål må være mellom 1 000 og 100 000' }) };
            }
            updates.step_goal = stepGoal;
          }
          if (data.totalWeeks !== undefined) {
            const totalWeeks = parseInt(data.totalWeeks);
            if (isNaN(totalWeeks) || totalWeeks < 1 || totalWeeks > 52) {
              return { statusCode: 400, body: JSON.stringify({ error: 'Antall uker må være mellom 1 og 52' }) };
            }
            updates.total_weeks = totalWeeks;
          }

          // Startdato oppdatering (nullstiller også pause) — valider format
          if (data.startDate !== undefined) {
            if (data.startDate !== null) {
              const d = new Date(data.startDate);
              if (isNaN(d.getTime())) {
                return { statusCode: 400, body: JSON.stringify({ error: 'Ugyldig startdato' }) };
              }
            }
            updates.start_date = data.startDate;
            updates.is_paused = false;
            updates.paused_at = null;
          }

          // Utfør én samlet UPDATE med CASE for å kun oppdatere felter som ble sendt
          if (Object.keys(updates).length > 0) {
            const hasStartDate = updates.start_date !== undefined;
            const hasDiet = updates.diet_plan !== undefined;
            const hasWorkout = updates.workout_plan !== undefined;
            const hasStepGoal = updates.step_goal !== undefined;
            const hasTotalWeeks = updates.total_weeks !== undefined;
            const updatedRows = await sql`
              WITH prev AS (
                SELECT id, diet_plan, workout_plan
                FROM users
                WHERE id = ${userId}
                FOR UPDATE
              )
              UPDATE users SET
                diet_plan = CASE WHEN ${hasDiet} THEN ${hasDiet ? updates.diet_plan : null} ELSE users.diet_plan END,
                workout_plan = CASE WHEN ${hasWorkout} THEN ${hasWorkout ? updates.workout_plan : null} ELSE users.workout_plan END,
                step_goal = CASE WHEN ${hasStepGoal} THEN ${hasStepGoal ? updates.step_goal : null} ELSE step_goal END,
                total_weeks = CASE WHEN ${hasTotalWeeks} THEN ${hasTotalWeeks ? updates.total_weeks : null} ELSE total_weeks END,
                start_date = CASE WHEN ${hasStartDate} THEN ${hasStartDate ? updates.start_date : null} ELSE start_date END,
                is_paused = CASE WHEN ${hasStartDate} THEN false ELSE is_paused END,
                paused_at = CASE WHEN ${hasStartDate} THEN NULL ELSE paused_at END
              FROM prev
              WHERE users.id = prev.id
              RETURNING
                prev.diet_plan AS "prevDietPlan",
                prev.workout_plan AS "prevWorkoutPlan",
                (prev.diet_plan IS DISTINCT FROM users.diet_plan) AS "dietChanged",
                (prev.workout_plan IS DISTINCT FROM users.workout_plan) AS "workoutChanged"
            `;
            const updatedRow = updatedRows[0];
            if (hasDiet && updatedRow?.dietChanged) {
              const prevEmpty = isStoredPlanEmpty(updatedRow.prevDietPlan, 'diet');
              const nextEmpty = isStoredPlanEmpty(updates.diet_plan, 'diet');
              if (!(prevEmpty && nextEmpty)) {
                await enqueuePlanPush(sql, {
                  userId,
                  planType: 'diet',
                  wasEmpty: prevEmpty && !nextEmpty
                });
              }
            }
            if (hasWorkout && updatedRow?.workoutChanged) {
              const prevEmpty = isStoredPlanEmpty(updatedRow.prevWorkoutPlan, 'workout');
              const nextEmpty = isStoredPlanEmpty(updates.workout_plan, 'workout');
              if (!(prevEmpty && nextEmpty)) {
                await enqueuePlanPush(sql, {
                  userId,
                  planType: 'workout',
                  wasEmpty: prevEmpty && !nextEmpty
                });
              }
            }
          }
        }
      }
      
      else if (type === 'new_checkin') {
        // Valider dato (ekte kalenderdato, ikke JS Date-rollover)
        if (!isValidCalendarDate(data.date)) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Ugyldig dato' }) };
        }

        // Valider checkin-data
        const validationErrors = validateCheckinData(data);
        if (validationErrors.length > 0) {
          return {
            statusCode: 400,
            body: JSON.stringify({ error: validationErrors.join(', ') })
          };
        }

        // Lengdebegrensning på kommentar
        if (data.comment && typeof data.comment === 'string' && data.comment.length > 5000) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Kommentar er for lang (maks 5 000 tegn)' }) };
        }

        if (data.idempotencyKey !== undefined && data.idempotencyKey !== null
          && !(typeof data.idempotencyKey === 'string' && IDEMPOTENCY_KEY_PATTERN.test(data.idempotencyKey))) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Ugyldig innsendingsnøkkel' }) };
        }
        const idempotencyKey = data.idempotencyKey || null;

        const cardio = parseInt(data.cardioSessions, 10) || 0;
        const strength = parseInt(data.strengthSessions, 10) || 0;
        const imagesJson = JSON.stringify(data.images || []);

        // Aktiv periode er allerede hentet sammen med tilgangssjekken over
        const periodId = targetUser.current_period_id || null;

        const insertedCheckin = await sql`
          INSERT INTO checkins (
            user_id, date, weight, sleep, energy, accuracy, 
            strength_sessions, cardio_sessions, steps_reached, taken_supplements, comment, images, period_id, idempotency_key
          )
          VALUES (
            ${userId}, 
            ${data.date}, 
            ${parseFloat(data.weight)}, 
            ${parseInt(data.sleep)}, 
            ${parseInt(data.energy)}, 
            ${parseInt(data.accuracy)}, 
            ${strength}, 
            ${cardio}, 
            ${Boolean(data.stepsReached)}, 
            ${Boolean(data.takenSupplements)}, 
            ${data.comment || ''}, 
            ${imagesJson},
            ${periodId},
            ${idempotencyKey}
          )
          ON CONFLICT (user_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
          RETURNING
            id, date, weight, sleep, energy, accuracy,
            strength_sessions as "strengthSessions",
            cardio_sessions as "cardioSessions",
            steps_reached as "stepsReached",
            taken_supplements as "takenSupplements",
            comment, image_url, images, created_at as timestamp,
            period_id as "periodId", is_read as "isRead"
        `;

        if (!insertedCheckin[0]) {
          // Samme utkast sendt på nytt (retry etter tapt svar): returner den lagrede rapporten, uten ny push.
          const existing = await sql`
            SELECT
              id, date, weight, sleep, energy, accuracy,
              strength_sessions as "strengthSessions",
              cardio_sessions as "cardioSessions",
              steps_reached as "stepsReached",
              taken_supplements as "takenSupplements",
              comment, image_url, images, created_at as timestamp,
              period_id as "periodId", is_read as "isRead"
            FROM checkins
            WHERE user_id = ${userId} AND idempotency_key = ${idempotencyKey}
          `;
          return {
            statusCode: 200,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              success: true,
              checkin: formatCheckinRecord(existing[0])
            })
          };
        }

        await runPushWithTimeout(async () => {
          // Målbrukeren er en aktiv utøver (sjekket over), så egne uleste rapporter er med i totalen.
          const counts = await getUnreadCounts(userId);
          const unreadCount = counts.count || 1;
          await sendCoachPushNotifications({
            athleteId: userId,
            athleteName: targetUser.name || 'En utøver',
            unreadCount,
            unreadTotal: counts.total || unreadCount
          });
        });

        return {
          statusCode: 200,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            success: true,
            checkin: formatCheckinRecord(insertedCheckin[0])
          })
        };
      }
      
      else if (type === 'update_checkin') {
        if (!data.checkinId) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Mangler checkin-ID' }) };
        }

        // Valider feltene som faktisk er sendt med
        const fieldsToValidate = {};
        ['weight', 'sleep', 'energy', 'accuracy', 'strengthSessions', 'cardioSessions', 'comment'].forEach(f => {
          if (data[f] !== undefined) fieldsToValidate[f] = data[f];
        });
        const validationErrors = validateCheckinData(fieldsToValidate, { requireRequiredFields: false });
        if (validationErrors.length > 0) {
          return { statusCode: 400, body: JSON.stringify({ error: validationErrors.join(', ') }) };
        }
        if (data.comment !== undefined && typeof data.comment === 'string' && data.comment.length > 5000) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Kommentar er for lang (maks 5 000 tegn)' }) };
        }

        const hasWeight = data.weight !== undefined;
        const hasSleep = data.sleep !== undefined;
        const hasEnergy = data.energy !== undefined;
        const hasAccuracy = data.accuracy !== undefined;
        const hasStrength = data.strengthSessions !== undefined;
        const hasCardio = data.cardioSessions !== undefined;
        const hasSteps = data.stepsReached !== undefined;
        const hasSupp = data.takenSupplements !== undefined;
        const hasComment = data.comment !== undefined;

        const isAthlete = authResult.role === 'athlete';

        const updated = await sql`
          WITH prev AS (SELECT is_read FROM checkins WHERE id = ${data.checkinId} AND user_id = ${userId})
          UPDATE checkins SET
            weight = CASE WHEN ${hasWeight} THEN ${hasWeight ? parseFloat(data.weight) : null} ELSE weight END,
            sleep = CASE WHEN ${hasSleep} THEN ${hasSleep ? parseInt(data.sleep) : null} ELSE sleep END,
            energy = CASE WHEN ${hasEnergy} THEN ${hasEnergy ? parseInt(data.energy) : null} ELSE energy END,
            accuracy = CASE WHEN ${hasAccuracy} THEN ${hasAccuracy ? parseInt(data.accuracy) : null} ELSE accuracy END,
            strength_sessions = CASE WHEN ${hasStrength} THEN ${hasStrength ? parseInt(data.strengthSessions, 10) || 0 : 0} ELSE strength_sessions END,
            cardio_sessions = CASE WHEN ${hasCardio} THEN ${hasCardio ? parseInt(data.cardioSessions, 10) || 0 : 0} ELSE cardio_sessions END,
            steps_reached = CASE WHEN ${hasSteps} THEN ${hasSteps ? Boolean(data.stepsReached) : false} ELSE steps_reached END,
            taken_supplements = CASE WHEN ${hasSupp} THEN ${hasSupp ? Boolean(data.takenSupplements) : false} ELSE taken_supplements END,
            comment = CASE WHEN ${hasComment} THEN ${hasComment ? (data.comment || '') : ''} ELSE comment END,
            is_read = CASE WHEN ${isAthlete} THEN false ELSE is_read END
          WHERE id = ${data.checkinId} AND user_id = ${userId}
          RETURNING
            id, date, weight, sleep, energy, accuracy,
            strength_sessions as "strengthSessions",
            cardio_sessions as "cardioSessions",
            steps_reached as "stepsReached",
            taken_supplements as "takenSupplements",
            comment, image_url, images, created_at as timestamp,
            period_id as "periodId", is_read as "isRead",
            (SELECT is_read FROM prev) as "wasRead"
        `;

        // SIKKERHET: WHERE user_id begrenser oppdateringen til valgt bruker.
        // Ingen rad tilbake betyr at rapporten ikke finnes eller tilhører en annen.
        if (!updated[0]) {
          return { statusCode: 403, body: JSON.stringify({ error: 'Ingen tilgang til denne rapporten' }) };
        }

        const { wasRead, ...updatedCheckin } = updated[0];

        // En rettet rapport blir ulest igjen; coach får varsel og badge-tall bare når den var lest.
        if (isAthlete && wasRead) {
          await runPushWithTimeout(async () => {
            const counts = await getUnreadCounts(userId);
            const unreadCount = counts.count || 1;
            await sendCoachPushNotifications({
              athleteId: userId,
              athleteName: targetUser.name || 'En utøver',
              unreadCount,
              unreadTotal: counts.total || unreadCount
            });
          });
        }

        return {
          statusCode: 200,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            success: true,
            checkin: formatCheckinRecord(updatedCheckin)
          })
        };
      }

      else if (type === 'delete_checkin') {
        if (!data.checkinId) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Mangler checkin-ID' }) };
        }

        // SIKKERHET: WHERE user_id begrenser slettingen til valgt bruker.
        // Coach kan slette for en utøver de har åpnet, men ikke på tvers av brukere.
        const deleted = await sql`
          DELETE FROM checkins WHERE id = ${data.checkinId} AND user_id = ${userId} RETURNING id, is_read
        `;

        if (deleted.length === 0) {
          return { statusCode: 403, body: JSON.stringify({ error: 'Ingen tilgang til denne rapporten' }) };
        }

        // Sletting av en ulest rapport endrer uleste-totalen, så badgen må synkes.
        if (!deleted[0].is_read) {
          await runPushWithTimeout(async () => syncCoachAppBadge(await countUnreadCheckinsTotal()));
        }
      }

      else if (type === 'mark_checkins_read') {
        // Coach-only sjekkes via COACH_ONLY_TYPES, target.role === 'athlete' sjekkes generelt
        // Valgfri grense: kun rapporter coach faktisk har sett. Uten grense markeres alle (gammel klient).
        const upToId = data.upToId === undefined || data.upToId === null ? null : parseInt(data.upToId, 10);
        const upToDate = data.upToCreatedAt === undefined || data.upToCreatedAt === null ? null : new Date(data.upToCreatedAt);
        if ((upToId !== null && !(upToId > 0)) || (upToDate !== null && isNaN(upToDate.getTime()))) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Ugyldig grense for lest-markering' }) };
        }
        const upToCreatedAt = upToDate ? upToDate.toISOString() : null;
        await sql`
          UPDATE checkins SET is_read = true
          WHERE user_id = ${userId} AND is_read = false
            AND (${upToId}::bigint IS NULL OR id <= ${upToId}::bigint)
            AND (${upToCreatedAt}::timestamptz IS NULL OR created_at < ${upToCreatedAt}::timestamptz + INTERVAL '1 millisecond')
        `;
        const unreadTotal = await countUnreadCheckinsTotal();
        // Synk iOS/web badge etter lesing — ellers blir den røde prikken hengende.
        await runPushWithTimeout(() => syncCoachAppBadge(unreadTotal));
        return {
          statusCode: 200,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ success: true, unreadTotal })
        };
      }
      
      else if (type === 'create_period') {
        // Opprett ny coaching-periode
        const { name, startingWeight, goalWeight } = data;

        // Valider input
        const periodName = (name && typeof name === 'string') ? name.trim().substring(0, 200) : '';
        if (!periodName) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Mangler navn på runde' }) };
        }
        const sw = parseFloat(startingWeight);
        if (isNaN(sw) || sw < 20 || sw > 500) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Startvekt må være mellom 20 og 500 kg' }) };
        }
        const gw = goalWeight ? parseFloat(goalWeight) : null;
        if (gw !== null && (isNaN(gw) || gw < 20 || gw > 500)) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Målvekt må være mellom 20 og 500 kg' }) };
        }

        const startDate = new Date().toISOString();

        const result = await sql`
          WITH deactivate_existing AS (
            UPDATE coaching_periods
            SET is_active = false
            WHERE user_id = ${userId}
          ),
          new_period AS (
            INSERT INTO coaching_periods (user_id, name, start_date, starting_weight, goal_weight, is_active)
            VALUES (${userId}, ${periodName}, ${startDate}, ${sw}, ${gw}, true)
            RETURNING id
          )
          UPDATE users SET current_period_id = (SELECT id FROM new_period), starting_weight = ${sw}
          WHERE id = ${userId}
          RETURNING (SELECT id FROM new_period) AS period_id
        `;

        if (!result[0]) {
          return { statusCode: 500, body: JSON.stringify({ error: 'Kunne ikke opprette runde' }) };
        }
        const newPeriodId = result[0].period_id;

        return {
          statusCode: 200,
          body: JSON.stringify({
            success: true,
            periodId: newPeriodId,
            period: {
              id: newPeriodId,
              name: periodName,
              startDate,
              startingWeight: sw,
              goalWeight: gw,
              isActive: true
            }
          })
        };
      }
      
      else if (type === 'end_period') {
        const periodId = parseInt(data.periodId, 10);

        if (!data.periodId || isNaN(periodId)) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Ugyldig periode-ID' }) };
        }
        
        // SIKKERHET: Sjekk at brukeren eier denne perioden
        const ownerCheck = await sql`
          SELECT id FROM coaching_periods WHERE id = ${periodId} AND user_id = ${userId}
        `;
        
        if (ownerCheck.length === 0) {
          return { statusCode: 403, body: JSON.stringify({ error: 'Ingen tilgang til denne perioden' }) };
        }
        
        const endDate = new Date().toISOString();

        await sql.transaction([
          sql`UPDATE coaching_periods SET end_date = ${endDate}, is_active = false WHERE id = ${periodId} AND user_id = ${userId}`,
          sql`UPDATE users SET current_period_id = NULL WHERE id = ${userId} AND current_period_id = ${periodId}`
        ]);
      }
      
      else if (type === 'update_period') {
        const { name, startDate, endDate, startingWeight, goalWeight, notes } = data;
        const periodId = parseInt(data.periodId, 10);

        if (!data.periodId || isNaN(periodId)) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Ugyldig periode-ID' }) };
        }
        
        // SIKKERHET: Sjekk at brukeren eier denne perioden
        const ownerCheck = await sql`
          SELECT id FROM coaching_periods WHERE id = ${periodId} AND user_id = ${userId}
        `;
        
        if (ownerCheck.length === 0) {
          return { statusCode: 403, body: JSON.stringify({ error: 'Ingen tilgang til denne perioden' }) };
        }
        
        // Samle uavhengige oppdateringer og kjør parallelt
        const queries = [];
        let parsedStartDate;
        let parsedEndDate;

        if (name !== undefined) {
          if (typeof name !== 'string') {
            return { statusCode: 400, body: JSON.stringify({ error: 'Navn må være tekst' }) };
          }
          const trimmedName = name.trim();
          if (!trimmedName) {
            return { statusCode: 400, body: JSON.stringify({ error: 'Navn kan ikke være tomt' }) };
          }
          if (trimmedName.length > 120) {
            return { statusCode: 400, body: JSON.stringify({ error: 'Navn er for langt (maks 120 tegn)' }) };
          }
          queries.push(sql`UPDATE coaching_periods SET name = ${trimmedName} WHERE id = ${periodId} AND user_id = ${userId}`);
        }

        if (startDate !== undefined) {
          if (startDate === null || startDate === '') {
            return { statusCode: 400, body: JSON.stringify({ error: 'Startdato kan ikke være tom' }) };
          }
          parsedStartDate = new Date(startDate);
          if (Number.isNaN(parsedStartDate.getTime())) {
            return { statusCode: 400, body: JSON.stringify({ error: 'Ugyldig startdato' }) };
          }
        }

        if (endDate !== undefined) {
          if (endDate === null || endDate === '') {
            parsedEndDate = null;
          } else {
            parsedEndDate = new Date(endDate);
            if (Number.isNaN(parsedEndDate.getTime())) {
              return { statusCode: 400, body: JSON.stringify({ error: 'Ugyldig sluttdato' }) };
            }
          }
        }

        if (parsedStartDate !== undefined || endDate !== undefined) {
          const existingPeriod = await sql`
            SELECT start_date as "startDate", end_date as "endDate", is_active as "isActive"
            FROM coaching_periods
            WHERE id = ${periodId} AND user_id = ${userId}
            LIMIT 1
          `;

          const currentPeriod = existingPeriod[0];
          if (!currentPeriod) {
            return { statusCode: 404, body: JSON.stringify({ error: 'Periode ikke funnet' }) };
          }
          const finalStartDate = parsedStartDate !== undefined ? parsedStartDate : new Date(currentPeriod.startDate);
          const finalEndDate = endDate !== undefined
            ? parsedEndDate
            : (currentPeriod.endDate ? new Date(currentPeriod.endDate) : null);

          if (finalEndDate && finalEndDate.getTime() < finalStartDate.getTime()) {
            return { statusCode: 400, body: JSON.stringify({ error: 'Sluttdato kan ikke være før startdato' }) };
          }

          if (currentPeriod.isActive && endDate !== undefined && finalEndDate !== null) {
            return { statusCode: 400, body: JSON.stringify({ error: 'Aktiv runde kan ikke ha sluttdato satt her' }) };
          }

          if (parsedStartDate !== undefined) {
            queries.push(sql`UPDATE coaching_periods SET start_date = ${parsedStartDate.toISOString()} WHERE id = ${periodId} AND user_id = ${userId}`);
          }

          if (endDate !== undefined) {
            queries.push(sql`UPDATE coaching_periods SET end_date = ${finalEndDate ? finalEndDate.toISOString() : null} WHERE id = ${periodId} AND user_id = ${userId}`);
          }
        }

        if (startingWeight !== undefined) {
          const swParsed = parseFloat(startingWeight);
          if (isNaN(swParsed) || swParsed < 20 || swParsed > 500) {
            return { statusCode: 400, body: JSON.stringify({ error: 'Startvekt må være mellom 20 og 500 kg' }) };
          }
          queries.push(sql`UPDATE coaching_periods SET starting_weight = ${swParsed} WHERE id = ${periodId} AND user_id = ${userId}`);
          queries.push(sql`UPDATE users SET starting_weight = ${swParsed} WHERE id = ${userId} AND current_period_id = ${periodId}`);
        }

        if (goalWeight !== undefined) {
          const goalVal = goalWeight ? parseFloat(goalWeight) : null;
          if (goalVal !== null && (isNaN(goalVal) || goalVal < 20 || goalVal > 500)) {
            return { statusCode: 400, body: JSON.stringify({ error: 'Målvekt må være mellom 20 og 500 kg' }) };
          }
          queries.push(sql`UPDATE coaching_periods SET goal_weight = ${goalVal} WHERE id = ${periodId} AND user_id = ${userId}`);
        }

        if (notes !== undefined) {
          if (typeof notes === 'string' && notes.length > 10000) {
            return { statusCode: 400, body: JSON.stringify({ error: 'Notater er for lange (maks 10 000 tegn)' }) };
          }
          queries.push(sql`UPDATE coaching_periods SET notes = ${notes} WHERE id = ${periodId} AND user_id = ${userId}`);
        }

        if (queries.length > 0) {
          await Promise.all(queries);
        }
      }

      else if (type === 'delete_period') {
        const periodId = Number(data.periodId);
        if (!Number.isInteger(periodId) || periodId <= 0) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Ugyldig runde-ID' }) };
        }

        const ownedPeriod = await sql`
          SELECT id FROM coaching_periods WHERE id = ${periodId} AND user_id = ${userId}
        `;
        if (ownedPeriod.length === 0) {
          return { statusCode: 404, body: JSON.stringify({ error: 'Runden ble ikke funnet' }) };
        }

        // Behold rapportene, men fjern koblingen til runden. Alle tre endringer
        // må lykkes samlet, slik at aktiv runde og rapporter aldri blir hengende.
        await sql.transaction([
          sql`UPDATE users SET current_period_id = NULL, starting_weight = NULL
              WHERE id = ${userId} AND current_period_id = ${periodId}`,
          sql`UPDATE checkins SET period_id = NULL
              WHERE user_id = ${userId} AND period_id = ${periodId}`,
          sql`DELETE FROM coaching_periods WHERE id = ${periodId} AND user_id = ${userId}`
        ]);
      }
      
      else if (type === 'add_gallery_image') {
        if (!data.imageUrl) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Mangler bilde-URL' }) };
        }
        // Valider at URL er en gyldig Cloudinary HTTPS-URL
        if (typeof data.imageUrl !== 'string' || !data.imageUrl.startsWith('https://res.cloudinary.com/')) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Ugyldig bilde-URL — kun Cloudinary-URLer er tillatt' }) };
        }
        const label = typeof data.label === 'string' ? data.label.trim().slice(0, 200) : '';
        // Valider dato (samme kalenderregel som new_checkin); krev gyldig dato fra klient
        const date = data.date;
        if (!isValidCalendarDate(date)) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Ugyldig dato' }) };
        }
        const weight = data.weight ? parseFloat(data.weight) : null;
        
        const insertedImages = await sql`
          INSERT INTO gallery_images (user_id, image_url, label, date, weight)
          VALUES (${userId}, ${data.imageUrl}, ${label}, ${date}, ${weight})
          RETURNING id
        `;

        return {
          statusCode: 200,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ success: true, imageId: insertedImages[0].id })
        };
      }
      
      else if (type === 'delete_gallery_image') {
        const imageId = Number(data.imageId);
        if (!Number.isInteger(imageId) || imageId <= 0) {
          return { statusCode: 400, body: JSON.stringify({ error: 'Ugyldig bilde-ID' }) };
        }
        const deleteResult = await sql`DELETE FROM gallery_images WHERE id = ${imageId} AND user_id = ${userId} RETURNING id`;
        if (deleteResult.length === 0) {
          return { statusCode: 404, body: JSON.stringify({ error: 'Bildet ble ikke funnet eller du har ikke tilgang' }) };
        }
      }

      else {
        return { statusCode: 400, body: JSON.stringify({ error: 'Ukjent handlingstype' }) };
      }

      return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ success: true }) };
    }

    return { statusCode: 405, body: JSON.stringify({ error: 'Metode ikke tillatt' }) };

  } catch (error) {
    console.error('Data error:', error);
    return { statusCode: 500, body: JSON.stringify({ error: 'Serverfeil ved databehandling' }) };
  }
};
