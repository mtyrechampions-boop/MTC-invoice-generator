import { redirect } from 'next/navigation';
import Link from 'next/link';
import Image from 'next/image';
import { getSessionUser } from '@/lib/auth';
import { isRegistrationOpen } from '@/lib/registration';
import { LoginForm } from './LoginForm';
import { Alert } from '@/components/ui';
import { ThemeToggle } from '@/components/theme/ThemeToggle';
import { appPath } from '@/lib/base-path';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Sign in' };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ registered?: string; setup?: string; next?: string }>;
}) {
  if (await getSessionUser()) redirect('/dashboard');
  const { registered, setup, next } = await searchParams;

  let needsSetup = false;
  let dbError: string | null = null;
  try {
    needsSetup = await isRegistrationOpen();
  } catch {
    // The message is intentionally generic; the real cause is on the server log.
    dbError = 'The application cannot reach its database. Contact your administrator.';
  }

  return (
    <main className="relative flex min-h-screen items-center justify-center bg-background p-4 sm:p-6">
      {/* The theme applies to the sign-in page too, so the control belongs
          here as well -- otherwise somebody who prefers the dark theme has to
          sign in through the light one to reach the switch. */}
      <div className="absolute right-3 top-3 sm:right-4 sm:top-4">
        <ThemeToggle />
      </div>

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
          <h1 className="mt-4 text-lg font-semibold tracking-tight">MTC Invoice Generator</h1>
          <p className="text-sm text-muted-foreground">Mobile Tyre Champions</p>
        </div>

        {dbError ? (
          <Alert tone="danger" className="mb-4">
            {dbError}
          </Alert>
        ) : null}

        {registered === '1' ? (
          <Alert tone="success" className="mb-4" title="Account created">
            Sign in with the administrator account you just set up.
          </Alert>
        ) : null}

        {next ? (
          <Alert tone="info" className="mb-4">
            Sign in to continue to that page.
          </Alert>
        ) : null}

        {setup === 'complete' && !needsSetup && !dbError ? (
          <Alert tone="info" className="mb-4" title="Initial setup is complete">
            Registration is closed. Ask an administrator to create an account for you.
          </Alert>
        ) : null}

        {needsSetup ? (
          <Alert tone="info" className="mb-4" title="No accounts yet">
            This installation has no users.{' '}
            <Link href="/register" className="font-medium underline">
              Create the administrator account
            </Link>
            .
          </Alert>
        ) : null}

        <LoginForm />

        <p className="mt-6 text-center text-xs text-muted-foreground">
          This is a private system for Mobile Tyre Champions employees. There is no
          public registration.
        </p>
      </div>
    </main>
  );
}
