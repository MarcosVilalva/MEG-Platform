import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({
    path: path.resolve(__dirname, '../.env')
});

export const prisma = new PrismaClient();

export * from '@prisma/client';
export {canonicalIncomePaymentMethod,REQUIRED_INCOME_PAYMENT_METHODS} from '../prisma/income-payment-method-policy';