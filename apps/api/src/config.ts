import 'dotenv/config';
import { z } from 'zod';
import { deriveAlexaSkillSecret } from './modules/notifications/alexa-auth';

const environmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().max(65535).default(3333),
  HOST: z.string().default('0.0.0.0'),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  JWT_SECRET: z.string().min(32).default('development-only-change-this-jwt-secret-now'),
  MEG_OPERATION_ID_HMAC_KEY: z.string().min(32).optional(),
  ADMIN_EMAIL: z.string().email().default('m_vilalva@hotmail.com'),
  RESEND_API_KEY: z.string().optional(),
  NOTIFICATION_EMAIL_FROM: z.string().default('MEG Finanças <onboarding@resend.dev>'),
  BREVO_API_KEY: z.string().optional(),
  BREVO_SENDER_EMAIL: z.string().email().optional(),
  BREVO_SENDER_NAME: z.string().default('MEG Finanças'),
  EVOLUTION_API_URL: z.string().url().optional(),
  EVOLUTION_API_KEY: z.string().optional(),
  EVOLUTION_INSTANCE: z.string().optional(),
  WHATSAPP_RECIPIENT: z.string().optional(),
  NOTIFICATION_CRON_SECRET: z.string().min(24).optional(),
  NOTIFICATION_WATCHDOG_SECRET: z.string().min(32).optional(),
  ALEXA_ANNOUNCEMENT_WEBHOOK_URL: z.string().url().optional(),
  ALEXA_OWNER_EMAIL: z.string().email().optional(),
  ALEXA_SKILL_SECRET: z.string().min(24).optional(),
  RUN_LEGACY_REPAIR: z.coerce.boolean().default(false),
  INTEGRATION_ENCRYPTION_KEY: z.string().min(32).optional()
});

const parsed = environmentSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid API environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

const values = parsed.data;
// Must be a stable, independent secret for the lifespan of the workspace.
// A change requires an explicit key-rotation migration before activation.
if (values.NODE_ENV === 'production' &&
    (!values.MEG_OPERATION_ID_HMAC_KEY || values.MEG_OPERATION_ID_HMAC_KEY === values.JWT_SECRET)) {
  console.error('MEG_OPERATION_ID_HMAC_KEY must be set and independent of JWT_SECRET in production.');
  process.exit(1);
}

const derivedAlexaSkillSecret = values.NOTIFICATION_CRON_SECRET
  ? deriveAlexaSkillSecret(values.NOTIFICATION_CRON_SECRET)
  : undefined;

if (values.NODE_ENV === 'production' && values.JWT_SECRET.includes('development-only')) {
  console.error('JWT_SECRET must be configured in production.');
  process.exit(1);
}

export const config = {
  nodeEnv: values.NODE_ENV,
  port: values.PORT,
  host: values.HOST,
  logLevel: values.LOG_LEVEL,
  jwtSecret: values.JWT_SECRET,
  operationIdentityHmacKey: values.MEG_OPERATION_ID_HMAC_KEY || 'development-test-only-identity-secret-not-for-production-v1',
  operationIdentityKeyVersion: 1,
  adminEmail: values.ADMIN_EMAIL,
  resendApiKey: values.RESEND_API_KEY,
  notificationEmailFrom: values.NOTIFICATION_EMAIL_FROM,
  brevoApiKey: values.BREVO_API_KEY,
  brevoSenderEmail: values.BREVO_SENDER_EMAIL,
  brevoSenderName: values.BREVO_SENDER_NAME,
  evolutionApiUrl: values.EVOLUTION_API_URL,
  evolutionApiKey: values.EVOLUTION_API_KEY,
  evolutionInstance: values.EVOLUTION_INSTANCE,
  whatsappRecipient: values.WHATSAPP_RECIPIENT,
  notificationCronSecret: values.NOTIFICATION_CRON_SECRET,
  notificationWatchdogSecret: values.NOTIFICATION_WATCHDOG_SECRET,
  alexaAnnouncementWebhookUrl: values.ALEXA_ANNOUNCEMENT_WEBHOOK_URL,
  alexaOwnerEmail: values.ALEXA_OWNER_EMAIL || values.ADMIN_EMAIL,
  alexaSkillSecret: values.ALEXA_SKILL_SECRET,
  alexaDerivedSkillSecret: derivedAlexaSkillSecret,
  runLegacyRepair: values.RUN_LEGACY_REPAIR,
  integrationEncryptionKey: values.INTEGRATION_ENCRYPTION_KEY || values.JWT_SECRET,
  corsOrigins: values.CORS_ORIGINS.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  isProduction: values.NODE_ENV === 'production'
} as const;
