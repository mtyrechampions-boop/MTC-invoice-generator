import { notFound } from 'next/navigation';
import { requirePermission, userHas } from '@/lib/permissions';
import { withPageAuth } from '@/lib/page-auth';
import { connectToDatabase } from '@/lib/db';
import { Customer } from '@/models/Customer';
import {
  customerFinancials,
  customerVehicles,
  customerInvoices,
} from '@/features/customer/queries';
import { objectId } from '@/lib/validation';
import { CustomerProfile } from '@/components/customers/CustomerProfile';

export const dynamic = 'force-dynamic';

export const metadata = { title: 'Customer' };

export default async function CustomerPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await withPageAuth(() => requirePermission('customer:read'));
  const { id } = await params;
  if (!objectId.safeParse(id).success) notFound();

  await connectToDatabase();
  const customer = await Customer.findById(id)
    .select('name phone email address notes isActive')
    .lean();
  if (!customer) notFound();

  const [financials, vehicles, history] = await Promise.all([
    customerFinancials(id),
    customerVehicles(id, { includeArchived: true }),
    customerInvoices(id, { page: 1, pageSize: 50 }),
  ]);

  return (
    <CustomerProfile
      customer={{
        id: String(customer._id),
        name: customer.name,
        phone: customer.phone ?? '',
        email: customer.email ?? '',
        address: customer.address ?? '',
        notes: customer.notes ?? '',
        isActive: customer.isActive,
      }}
      financials={financials}
      vehicles={vehicles}
      invoices={history.rows}
      canEdit={userHas(user, 'customer:update')}
      canArchive={userHas(user, 'customer:archive')}
    />
  );
}
