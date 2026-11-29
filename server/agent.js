import 'dotenv/config';
import { z } from 'zod';
import {
  FunctionTool,
  Gemini,
  InMemoryRunner,
  LlmAgent,
  isFinalResponse,
  stringifyContent,
} from '@google/adk';

// ---------------------------------------------------------------
// 0. Environment variable validation
// ---------------------------------------------------------------

const requiredEnvVariables = [
  'GEMINI_API_KEY',
  'BREVO_API_KEY',
  'MAIL_FROM',
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
];

for (const variable of requiredEnvVariables) {
  if (!process.env[variable] || !process.env[variable].trim()) {
    throw new Error(`${variable} is missing from your .env file.`);
  }
}

const GEMINI_MODEL =
  process.env.GEMINI_MODEL || 'gemini-3.5-flash';

// ---------------------------------------------------------------
// 1. Brevo Email Tool
// ---------------------------------------------------------------

const sendEmailTool = new FunctionTool({
  name: 'sendEmail',

  description:
    'Send a professional email to a recipient using the Brevo email API.',

  parameters: z.object({
    recipientEmail: z
      .string()
      .email('A valid recipient email address is required.')
      .describe('The recipient email address.'),

    subject: z
      .string()
      .min(1, 'Email subject cannot be empty.')
      .describe('A clear and professional email subject.'),

    body: z
      .string()
      .min(1, 'Email body cannot be empty.')
      .describe('The complete plain-text email body.'),
  }),

  execute: async ({ recipientEmail, subject, body }) => {
    try {
      // Validate sender configuration
      if (!process.env.MAIL_FROM) {
        return {
          status: 'error',
          message: 'MAIL_FROM is missing from the .env file.',
        };
      }

      // Send email through Brevo
      const res = await fetch(
        'https://api.brevo.com/v3/smtp/email',
        {
          method: 'POST',
          headers: {
            'api-key': process.env.BREVO_API_KEY,
            'Content-Type': 'application/json',
            accept: 'application/json',
          },

          body: JSON.stringify({
            sender: {
              name: process.env.MAIL_FROM_NAME || 'Mail Agent',
              email: process.env.MAIL_FROM,
            },

            to: [{ email: recipientEmail }],
            subject,
            textContent: body,
          }),
        }
      );

      // Read response safely (Brevo may return empty response bodies)
      const responseText = await res.text();

      let data = {};

      if (responseText) {
        try {
          data = JSON.parse(responseText);
        } catch {
          data = { message: responseText };
        }
      }

      // Brevo request failed
      if (!res.ok) {
        console.error('Brevo API request failed:');
        console.error('Status:', res.status);
        console.error('Response:', data);

        return {
          status: 'error',
          message:
            data.message ||
            data.code ||
            `Brevo request failed with HTTP ${res.status}.`,
        };
      }

      // Brevo accepted the email
      console.log('Brevo accepted the email request.');
      console.log('Recipient:', recipientEmail);
      console.log('Message ID:', data.messageId || 'Not provided');

      return {
        status: 'success',
        message: `Email successfully sent to ${recipientEmail}.`,
        messageId: data.messageId || null,
      };
    } catch (error) {
      console.error('Brevo request exception:', error.message);

      return {
        status: 'error',
        message: `Email sending failed: ${error.message}`,
      };
    }
  },
});

// ---------------------------------------------------------------
// 2. Gemini Email Agent
// ---------------------------------------------------------------

export const agent = new LlmAgent({
  name: 'email_dispatch_agent',

  model: new Gemini({
    apiKey: process.env.GEMINI_API_KEY,
    model: GEMINI_MODEL,
  }),

  instruction: `
You are an intelligent AI email drafting and dispatch assistant.

Your task is to understand the user's request, draft an email,
and send it using the sendEmail tool when the user has provided
enough information.

RULES:

1. Understand the user's intent and email context.

2. Identify the recipient email address.
   If the recipient email address is missing, DO NOT call sendEmail.
   Ask the user to provide the recipient's email address.

3. Create a suitable, professional subject line.

4. Draft a complete, clear, professional email body.
   The body must contain the actual email content.
   Do not include unnecessary explanations outside the email.

5. Use the sendEmail tool to send the email.

6. Call sendEmail no more than once for a single user request.

7. If the tool returns status "success", confirm that the email
   was successfully sent.

8. If the tool returns status "error", do not claim that the
   email was sent. Explain that sending failed.

9. Never invent a recipient email address.

10. Never claim an email was sent unless the tool confirms success.

11. If the user is only asking to draft an email and does not
    request sending, provide the draft without calling the tool.

12. Keep your final response concise and clear.
`,

  tools: [sendEmailTool],
});

// ---------------------------------------------------------------
// 3. ADK Runner
// ---------------------------------------------------------------

const APP_NAME = 'email_agent_app';
const USER_ID = 'demo_user';

const runner = new InMemoryRunner({
  agent,
  appName: APP_NAME,
});

// ---------------------------------------------------------------
// 4. handleUserRequest() - Used by index.js
// ---------------------------------------------------------------

export async function handleUserRequest(prompt) {
  if (
    typeof prompt !== 'string' ||
    prompt.trim().length === 0
  ) {
    throw new Error('Prompt must be a non-empty string.');
  }

  const cleanPrompt = prompt.trim();

  // Create a new session for this request
  const session = await runner.sessionService.createSession({
    appName: APP_NAME,
    userId: USER_ID,
  });

  let reply = '';
  let emailSent = false;
  let toolError = null;
  let email = null;

  console.log('Processing email agent request...');
  console.log('Model:', GEMINI_MODEL);

  try {
    for await (const event of runner.runAsync({
      userId: USER_ID,
      sessionId: session.id,

      newMessage: {
        role: 'user',
        parts: [{ text: cleanPrompt }],
      },
    })) {
      // Handle ADK / Gemini errors
      if (event.errorCode || event.errorMessage) {
        throw new Error(
          `Model error: ${event.errorCode || ''} ${
            event.errorMessage || ''
          }`.trim()
        );
      }

      const parts = event.content?.parts || [];

      for (const part of parts) {
        // Capture the email details generated by Gemini
        if (part.functionCall?.name === 'sendEmail') {
          const args = part.functionCall.args || {};

          email = {
            recipientEmail: args.recipientEmail || null,
            subject: args.subject || null,
            body: args.body || null,
          };
        }

        // Capture the result returned by Brevo's tool
        if (part.functionResponse?.name === 'sendEmail') {
          const toolResponse =
            part.functionResponse.response || {};

          if (toolResponse.status === 'success') {
            emailSent = true;
            toolError = null;

            console.log('Email tool execution succeeded.');
          } else {
            emailSent = false;
            toolError =
              toolResponse.message ||
              'The email could not be sent.';

            console.error('Email tool execution failed:', toolError);
          }
        }
      }

      // Capture the final response from the agent
      if (isFinalResponse(event)) {
        reply = stringifyContent(event).trim();
      }
    }

    // Fallback if ADK didn't provide a final text response
    if (!reply) {
      reply = emailSent
        ? 'Your email was successfully sent.'
        : toolError
          ? `Email sending failed: ${toolError}`
          : 'I could not generate a response. Please try again.';
    }

    return {
      reply,
      emailSent,
      toolError,
      email,
    };
  } catch (error) {
    console.error('Email agent execution failed:', error.message);

    throw error;
  }
}