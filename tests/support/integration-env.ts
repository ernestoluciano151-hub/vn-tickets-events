import { loadDotEnv, testDatabaseUrl } from "./load-env";

loadDotEnv();
process.env.DATABASE_URL = testDatabaseUrl();
process.env.PAYMENTS_MODE = "mock";
process.env.LOG_LEVEL = "error";
