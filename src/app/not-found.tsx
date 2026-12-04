import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <div className="text-center">
        <p className="text-sm font-semibold text-muted-foreground">404</p>
        <h1 className="mt-2 text-xl font-semibold">Page not found</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          That page does not exist or you do not have access to it.
        </p>
        <Link href="/dashboard" className="mt-4 inline-block text-sm font-medium text-primary underline">
          Back to the dashboard
        </Link>
      </div>
    </main>
  );
}
