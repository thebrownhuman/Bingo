import { prepareAdmins } from './api';

/** Runs after the web servers are up: gets the e2e admin accounts ready (handles a forced password change). */
export default async function globalSetup(): Promise<void> {
  await prepareAdmins();
}
