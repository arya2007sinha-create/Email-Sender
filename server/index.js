import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { createClient } from '@supabase/supabase-js';
import { handleUserRequest } from './agent.js';

// ---------------------------------------------------------------
// 1. Environment variable validation
// ---------------------------------------------------------------

const requiredEnvVariables = [
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
];

for (const variable of requiredEnvVariables) {
  if (!process.env[variable] || !process.env[variable].trim()) {
    throw new Error(`${variable} is missing from your .env file.`);
  }
}

// ---------------------------------------------------------------
// 2. Express configuration
// ---------------------------------------------------------------

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: '1mb' }));

// ---------------------------------------------------------------
// 3. Supabase configuration
// ---------------------------------------------------------------

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  }
);

// ---------------------------------------------------------------
// 4. Supabase Email Logging
// ---------------------------------------------------------------
// This function never throws.
// A database logging failure must not crash the email API response.

async function logEmail(record) {
  try {
    const { data, error } = await supabase
      .from('email_logs')
      .insert(record)
      .select();

    if (error) {
      console.error('-----------------------------------');
      console.error('Supabase insert failed');
      console.error('Message:', error.message);
      console.error('Code:', error.code);
      console.error('Details:', error.details);
      console.error('Hint:', error.hint);
      console.error(
        'Full error:',
        JSON.stringify(error, null, 2)
      );
      console.error('-----------------------------------');

      return false;
    }

    console.log('Email log saved successfully.');

    return true;
  } catch (error) {
    console.error('Unexpected Supabase logging error:');
    console.error(error);

    return false;
  }
}

// ---------------------------------------------------------------
// 5. Health Check Route
// ---------------------------------------------------------------

app.get('/', (req, res) => {
  res.status(200).json({
    success: true,
    message: 'AI Email Agent backend is running.',
  });
});

// ---------------------------------------------------------------
// 6. Send Email Route
// ---------------------------------------------------------------

app.post('/api/send-email', async (req, res) => {
  try {
    const context = req.body?.context;

    // Validate user input
    if (
      typeof context !== 'string' ||
      context.trim().length === 0
    ) {
      return res.status(400).json({
        success: false,
        error: 'A valid "context" string is required.',
      });
    }

    console.log('-----------------------------------');
    console.log('New email agent request received.');
    console.log('-----------------------------------');

    // Execute Gemini email agent
    const result = await handleUserRequest(context.trim());

    // Save email information in Supabase
    const logged = await logEmail({
      mail_id: result.email?.recipientEmail ?? null,
      subject: result.email?.subject ?? null,
      content: result.email?.body ?? null,
      sent_status: Boolean(result.emailSent),
    });

    // Return result to frontend / Postman
    return res.status(200).json({
      success: Boolean(result.emailSent),
      data: result.reply || '',
      error: result.toolError || null,
      logged,
    });
  } catch (error) {
    console.error('-----------------------------------');
    console.error('Error executing email agent:');
    console.error(error);
    console.error('-----------------------------------');

    // Attempt to log the failed request.
    // This will not throw even if Supabase is unavailable.
    await logEmail({
      mail_id: null,
      subject: null,
      content: null,
      sent_status: false,
    });

    return res.status(500).json({
      success: false,
      error: 'An error occurred while processing the request.',
      details: error.message || 'Unknown server error.',
    });
  }
});

// ---------------------------------------------------------------
// 7. Invalid JSON Handling
// ---------------------------------------------------------------

app.use((error, req, res, next) => {
  if (error instanceof SyntaxError && error.status === 400 && 'body' in error) {
    return res.status(400).json({
      success: false,
      error: 'Invalid JSON request body.',
    });
  }

  next(error);
});

// ---------------------------------------------------------------
// 8. Global Error Handler
// ---------------------------------------------------------------

app.use((error, req, res, next) => {
  console.error('Unhandled Express error:', error);

  if (res.headersSent) {
    return next(error);
  }

  return res.status(500).json({
    success: false,
    error: 'Internal server error.',
  });
});

// ---------------------------------------------------------------
// 9. Start Server
// ---------------------------------------------------------------

app.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
  console.log(`Health check: http://localhost:${PORT}/`);
  console.log(`Email endpoint: http://localhost:${PORT}/api/send-email`);
});