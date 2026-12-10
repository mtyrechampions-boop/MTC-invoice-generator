import { redirect } from 'next/navigation';
import Image from 'next/image';
import { getSessionUser } from '@/lib/auth';
import { isRegistrationOpen } from '@/lib/registration';
import { RegisterForm } from './RegisterForm';
import { Alert } from '@/components/ui';
import { appPath } from '@/lib/base-path';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'First-time setup' };

/**
 * First-time administrator registration.
 *
 * Open only while the application has no accounts. Once the first one exists,
 * this page sends visitors to /login -- there is no second way in, and no token
 * or secret is involved at any point.
 */
export default async function RegisterPage() {
  if (await getSessionUser()) redirect('/dashboard');

  let open = false;
  let dbError: string | null = null;
  try {
    open = await isRegistrationOpen();
  } catch {
    // The message is intentionally generic; the real cause is on the server log.
    dbError = 'The application cannot reach its database. Contact your administrator.';
  }

  // Setup already done: no page, no form, no hint about who the administrator is.
  if (!dbError && !open) redirect('/login?setup=complete');

  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-4 sm:p-6">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <Image
            src={appPath('/assets/mtc-logo-128.png')}
            alt="Mobile Tyre Champions"
            width={64}
            height={64}
            priority
            unoptimized
          />
          <h1 className="mt-4 text-lg font-semibold tracking-tight">First-time setup</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Create the administrator account for MTC Invoice Generator.
          </p>
        </div>

        {dbError ? (
          <Alert tone="danger" className="mb-4">
            {dbError}
          </Alert>
        ) : (
          <RegisterForm />
        )}

        <p className="mt-6 text-center text-xs text-muted-foreground">
          This account has full access. After it is created, registration closes
          permanently and further accounts are added from within the application.
        </p>
      </div>
    </main>
  );
}
