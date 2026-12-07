import { requireUser } from '@/lib/permissions';
import { withPageAuth } from '@/lib/page-auth';
import { ChangePasswordForm } from '@/components/settings/ChangePasswordForm';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Change password' };

export default async function ChangePasswordPage() {
  const user = await withPageAuth(() => requireUser());

  return (
    <div className="mx-auto max-w-md">
      <div className="mb-5">
        <h1 className="text-xl font-semibold tracking-tight">Change your password</h1>
        <p className="text-sm text-muted-foreground">
          Signed in as {user.email}. Changing your password signs out your other devices.
        </p>
      </div>
      <ChangePasswordForm mustChange={user.mustChangePassword} />
    </div>
  );
}
