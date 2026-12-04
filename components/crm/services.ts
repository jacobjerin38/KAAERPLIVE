import { Deal, Contact, LeadAnalysis, Task, Stage, Lead, Customer, Opportunity, CRMCustomerWorkOrder } from "./types";
import { supabase } from "../../lib/supabase";
import { CRMStage, CRMTaskStatus, CRMTaskPriority, CRMDocument, CRMActivity } from "../../types";

// --- Gemini Live API Client ---
// Live API Client Placeholder
export const getLiveClient = (): any => {
  throw new Error("Gemini Live API is not configured. Please install @google/genai package and set VITE_GEMINI_API_KEY.");
};

// --- Supabase Services ---

// MASTERS
export const getStages = async (): Promise<CRMStage[]> => {
  const { data, error } = await supabase
    .from('org_crm_stages')
    .select('*')
    .order('position', { ascending: true });

  if (error || !data || data.length === 0) {
    return [
      { id: '10000000-0000-0000-0000-000000000001', name: 'Qualification', position: 1, win_probability: 10, status: 'Active' },
      { id: '10000000-0000-0000-0000-000000000002', name: 'Proposal Sent', position: 2, win_probability: 50, status: 'Active' },
      { id: '10000000-0000-0000-0000-000000000003', name: 'Negotiation', position: 3, win_probability: 80, status: 'Active' },
      { id: '10000000-0000-0000-0000-000000000004', name: 'Won', position: 4, win_probability: 100, status: 'Active' },
      { id: '10000000-0000-0000-0000-000000000005', name: 'Lost', position: 5, win_probability: 0, status: 'Active' },
    ] as any;
  }
  return (data || []) as any as CRMStage[];
}

export const getTaskStatuses = async (): Promise<CRMTaskStatus[]> => {
  const { data, error } = await (supabase as any).from('org_task_status')
    .select('*');
  if (error) return [];
  return (data || []) as any as CRMTaskStatus[];
}

export const getTaskPriorities = async (): Promise<CRMTaskPriority[]> => {
  const { data, error } = await (supabase as any).from('org_task_priority')
    .select('*');
  if (error) return [];
  return (data || []) as any as CRMTaskPriority[];
}

// ACCESS CONTROL HELPERS
export const checkIsAdmin = (role?: string | null): boolean => {
  if (!role) return false;
  const r = role.toLowerCase().trim();
  if (['admin', 'super admin', 'managing director', 'general manager', 'ceo', 'coo', 'cto', 'owner', 'director', 'general_manager'].includes(r)) return true;
  if (r.includes('admin') || r.includes('director') || r.includes('manager') || r.includes('head') || r.includes('lead')) return true;
  return false;
};

export const getLinkedEmployeeId = async (profileId: string): Promise<string | undefined> => {
  try {
    const { data } = await supabase
      .from('employees')
      .select('id')
      .eq('profile_id', profileId)
      .maybeSingle();
    return data?.id;
  } catch (e) {
    return undefined;
  }
};

export const getSalesReps = async (companyId: string): Promise<{ id: string; name: string; profileId?: string }[]> => {
  try {
    let query = (supabase as any)
      .from('employees')
      .select('id, name, profile_id')
      .order('name');

    if (companyId) {
      query = query.eq('company_id', companyId);
    }
    query = query.neq('status', 'Resigned');

    const { data, error } = await query;
    if (error) {
      console.warn('Could not load employees for sales reps, falling back to profiles:', error);
      const { data: profs } = await supabase.from('profiles').select('id, full_name').order('full_name');
      return (profs || []).map((p: any) => ({ id: p.id, name: p.full_name || 'User', profileId: p.id }));
    }

    return (data || []).map((e: any) => ({
      id: e.id,
      name: e.name,
      profileId: e.profile_id
    }));
  } catch (e) {
    console.error('Error fetching sales reps:', e);
    return [];
  }
};

export interface ResolvedPerson {
  id: string;
  name: string;
  email?: string;
}

export const getPersonResolver = async (companyId?: string): Promise<(idOrEmail?: string | null) => ResolvedPerson | undefined> => {
  try {
    let empQuery = (supabase as any)
      .from('employees')
      .select('id, name, profile_id, email, office_email, personal_email');
    if (companyId) empQuery = empQuery.eq('company_id', companyId);

    let profQuery = supabase.from('profiles').select('id, full_name, email, employee_id');
    if (companyId) profQuery = (profQuery as any).eq('company_id', companyId);

    const [{ data: emps }, { data: profs }] = await Promise.all([
      empQuery,
      profQuery
    ]);

    const map = new Map<string, ResolvedPerson>();

    (emps || []).forEach((e: any) => {
      const person: ResolvedPerson = { 
        id: e.id, 
        name: e.name || 'Employee', 
        email: e.email || e.office_email || e.personal_email 
      };
      map.set(e.id, person);
      if (e.profile_id) map.set(e.profile_id, person);
      if (e.email) map.set(e.email.toLowerCase(), person);
      if (e.office_email) map.set(e.office_email.toLowerCase(), person);
      if (e.personal_email) map.set(e.personal_email.toLowerCase(), person);
    });

    (profs || []).forEach((p: any) => {
      if (!map.has(p.id)) {
        const person: ResolvedPerson = { 
          id: p.id, 
          name: p.full_name || p.email?.split('@')[0] || 'User', 
          email: p.email 
        };
        map.set(p.id, person);
        if (p.email) map.set(p.email.toLowerCase(), person);
      }
      if (p.employee_id && map.has(p.employee_id)) {
        map.set(p.id, map.get(p.employee_id)!);
      }
    });

    return (idOrEmail?: string | null): ResolvedPerson | undefined => {
      if (!idOrEmail) return undefined;
      const key = idOrEmail.trim();
      return map.get(key) || map.get(key.toLowerCase());
    };
  } catch (err) {
    console.warn('Error creating person resolver:', err);
    return () => undefined;
  }
};

interface AccessFilter {
  isSalesRep: boolean;
  userId?: string;
  employeeId?: string;
}

const getAccessFilter = async (): Promise<AccessFilter> => {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { isSalesRep: false };

  // Fetch role
  const { data: profile } = await supabase
    .from('profiles')
    .select('role')
    .eq('id', user.id)
    .maybeSingle();

  const isAdmin = checkIsAdmin(profile?.role);

  if (isAdmin) {
    return { isSalesRep: false, userId: user.id };
  }

  // Get employee record linked to profile_id
  const empId = await getLinkedEmployeeId(user.id);

  return { 
    isSalesRep: true, 
    userId: user.id, 
    employeeId: empId 
  };
};

// LEADS
export const getLeads = async (
  userId?: string,
  userRole?: string | null,
  filterOwnerId?: string,
  companyId?: string
): Promise<Lead[]> => {
  let effectiveUserId = userId;
  let effectiveUserRole = userRole;
  let effectiveCompanyId = companyId;

  if (!effectiveUserId && effectiveUserId !== '') {
    const { data: { user } } = await supabase.auth.getUser();
    effectiveUserId = user?.id;
  }
  if ((effectiveUserRole === undefined || !effectiveCompanyId) && effectiveUserId) {
    const { data: profile } = await supabase
      .from('profiles')
      .select('role, company_id')
      .eq('id', effectiveUserId)
      .maybeSingle();
    if (effectiveUserRole === undefined) effectiveUserRole = profile?.role || null;
    if (!effectiveCompanyId) effectiveCompanyId = profile?.company_id || undefined;
  }

  const isAdmin = checkIsAdmin(effectiveUserRole);

  let query = (supabase as any).from('crm_leads')
    .select('*');

  if (effectiveCompanyId) {
    query = query.eq('company_id', effectiveCompanyId);
  }

  if (isAdmin) {
    if (filterOwnerId && filterOwnerId !== 'ALL') {
      query = query.or(`created_by.eq.${filterOwnerId},lead_owner_id.eq.${filterOwnerId}`);
    }
  } else if (effectiveUserId) {
    const empId = await getLinkedEmployeeId(effectiveUserId);
    const conditions = [
      `created_by.eq.${effectiveUserId}`,
      `lead_owner_id.eq.${effectiveUserId}`
    ];
    if (empId) {
      conditions.push(`lead_owner_id.eq.${empId}`);
      conditions.push(`created_by.eq.${empId}`);
    }
    query = query.or(conditions.join(','));
  }

  const { data, error } = await query.order('created_at', { ascending: false });

  if (error) {
    console.error('Error fetching leads:', error);
    return [];
  }

  const leads = data || [];
  if (leads.length > 0) {
    const resolve = await getPersonResolver(effectiveCompanyId);
    leads.forEach((l: any) => {
      l.name = [l.first_name, l.last_name].filter(Boolean).join(' ') || l.organization_name || 'Unnamed Lead';
      l.company = l.organization_name;
      if (l.lead_owner_id) {
        l.lead_owner = resolve(l.lead_owner_id);
      }
      if (l.created_by) {
        l.creator = resolve(l.created_by);
      }
    });
  }

  return leads;
};

export const createLead = async (lead: Partial<Lead>): Promise<Lead | null> => {
  const cleanLead: any = { ...lead };
  delete cleanLead.creator;
  delete cleanLead.lead_owner;
  delete cleanLead.owner;

  // crm_leads.first_name is NOT NULL in database
  if (!cleanLead.first_name && cleanLead.last_name) {
    cleanLead.first_name = cleanLead.last_name;
  }
  if (!cleanLead.first_name && cleanLead.organization_name) {
    cleanLead.first_name = cleanLead.organization_name;
  }
  if (!cleanLead.first_name) {
    cleanLead.first_name = 'New Lead';
  }

  // Ensure company_id is populated
  if (!cleanLead.company_id && cleanLead.created_by) {
    const { data: profile } = await supabase
      .from('profiles')
      .select('company_id')
      .eq('id', cleanLead.created_by)
      .maybeSingle();
    if (profile?.company_id) cleanLead.company_id = profile.company_id;
  }

  const { data, error } = await (supabase as any).from('crm_leads')
    .insert([cleanLead])
    .select()
    .single();

  if (error) {
    console.error('Error creating lead:', error);
    return null;
  }

  if (data) {
    const leadName = [data.first_name, data.last_name].filter(Boolean).join(' ');
    await logActivity({
      company_id: data.company_id,
      entity_type: 'lead',
      entity_id: data.id,
      action: 'created',
      description: `Added new lead "${leadName}"${data.organization_name ? ` (${data.organization_name})` : ''}`,
      performed_by: data.lead_owner_id || data.created_by
    });
  }

  return data;
};

export const updateLead = async (id: string, updates: Partial<Lead>): Promise<Lead | null> => {
  const cleanUpdates: any = { ...updates };
  delete cleanUpdates.creator;
  delete cleanUpdates.lead_owner;
  delete cleanUpdates.owner;
  delete cleanUpdates.id;

  const { data, error } = await (supabase as any).from('crm_leads')
    .update(cleanUpdates)
    .eq('id', id)
    .select()
    .single();

  if (error) {
    console.error('Error updating lead:', error);
    return null;
  }
  return data;
};

// CUSTOMERS
export const getCustomers = async (
  userId?: string,
  userRole?: string | null,
  filterOwnerId?: string,
  companyId?: string
): Promise<Customer[]> => {
  let effectiveUserId = userId;
  let effectiveUserRole = userRole;
  let effectiveCompanyId = companyId;

  if (!effectiveUserId && effectiveUserId !== '') {
    const { data: { user } } = await supabase.auth.getUser();
    effectiveUserId = user?.id;
  }
  if ((effectiveUserRole === undefined || !effectiveCompanyId) && effectiveUserId) {
    const { data: profile } = await supabase
      .from('profiles')
      .select('role, company_id')
      .eq('id', effectiveUserId)
      .maybeSingle();
    if (effectiveUserRole === undefined) {
      effectiveUserRole = profile?.role || null;
    }
    if (!effectiveCompanyId && profile?.company_id) {
      effectiveCompanyId = profile.company_id;
    }
  }

  const isAdmin = checkIsAdmin(effectiveUserRole);

  let query = (supabase as any).from('crm_customers').select(`*`);

  if (effectiveCompanyId) {
    query = query.eq('company_id', effectiveCompanyId);
  }

  if (isAdmin) {
    if (filterOwnerId && filterOwnerId !== 'ALL') {
      query = query.or(`created_by.eq.${filterOwnerId},owner_id.eq.${filterOwnerId}`);
    }
  } else if (effectiveUserId) {
    const empId = await getLinkedEmployeeId(effectiveUserId);
    const conditions = [
      `created_by.eq.${effectiveUserId}`,
      `owner_id.eq.${effectiveUserId}`
    ];
    if (empId) {
      conditions.push(`owner_id.eq.${empId}`);
      conditions.push(`created_by.eq.${empId}`);
    }
    query = query.or(conditions.join(','));
  }

  const { data, error } = await query.order('name', { ascending: true });

  if (error) {
    console.error('Error fetching customers:', error);
    return [];
  }

  const customers = data || [];
  if (customers.length > 0) {
    const resolve = await getPersonResolver(effectiveCompanyId);
    customers.forEach((c: any) => {
      if (c.owner_id) {
        c.owner = resolve(c.owner_id);
      }
      if (c.created_by) {
        c.creator = resolve(c.created_by);
      }
    });
  }

  return customers;
};

const ALLOWED_CUSTOMER_FIELDS = [
  'name',
  'customer_type',
  'lifecycle_stage',
  'primary_email',
  'primary_phone',
  'billing_address_line_1',
  'billing_address_line_2',
  'billing_city',
  'billing_state',
  'billing_country',
  'billing_zip_code',
  'website',
  'industry',
  'tax_id',
  'owner_id',
  'created_by',
  'status',
  'start_date',
  'remarks',
  'contract_number',
  'contract_title',
  'contract_type'
];

function sanitizeCustomerData(data: Partial<Customer>): Record<string, any> {
  const clean: Record<string, any> = {};
  for (const field of ALLOWED_CUSTOMER_FIELDS) {
    if (field in data) {
      const val = (data as any)[field];
      if (val === undefined || val === '') {
        clean[field] = null;
      } else if (typeof val === 'string') {
        clean[field] = val.trim();
      } else {
        clean[field] = val;
      }
    }
  }
  return clean;
}

export const createCustomer = async (customer: Partial<Customer>): Promise<Customer | null> => {
  if (!customer.name || !customer.name.trim()) {
    throw new Error('Customer Name is required.');
  }

  let effectiveCompanyId = customer.company_id;
  let effectiveUserId = customer.owner_id || customer.created_by;

  if (!effectiveCompanyId || !effectiveUserId) {
    const { data: { user } } = await supabase.auth.getUser();
    if (user) {
      if (!effectiveUserId) effectiveUserId = user.id;
      if (!effectiveCompanyId) {
        const { data: profile } = await supabase
          .from('profiles')
          .select('company_id')
          .eq('id', user.id)
          .maybeSingle();
        effectiveCompanyId = profile?.company_id;
      }
    }
  }

  if (!effectiveCompanyId) {
    throw new Error('Company context is required to create a CRM customer.');
  }

  const cleanFields = sanitizeCustomerData(customer);
  const payload = {
    ...cleanFields,
    name: customer.name.trim(),
    company_id: effectiveCompanyId,
    owner_id: cleanFields.owner_id || effectiveUserId,
    created_by: cleanFields.created_by || effectiveUserId,
    status: cleanFields.status || 'Active',
    customer_type: cleanFields.customer_type || 'Company',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };

  const { data, error } = await (supabase as any).from('crm_customers')
    .insert([payload])
    .select()
    .single();

  if (error) {
    console.error('Error creating customer:', error);
    throw new Error(error.message || 'Failed to create customer');
  }

  if (data) {
    await logActivity({
      company_id: data.company_id,
      entity_type: 'customer',
      entity_id: data.id,
      action: 'created',
      description: `Added customer "${data.name}"`,
      performed_by: data.owner_id || data.created_by
    });
  }

  return data;
};

export const updateCustomer = async (id: string, updates: Partial<Customer>): Promise<Customer | null> => {
  const cleanUpdates = sanitizeCustomerData(updates);
  cleanUpdates.updated_at = new Date().toISOString();

  const { data, error } = await (supabase as any).from('crm_customers')
    .update(cleanUpdates)
    .eq('id', id)
    .select()
    .single();

  if (error) {
    console.error('Error updating customer:', error);
    throw new Error(error.message || 'Failed to update customer');
  }

  if (data) {
    await logActivity({
      company_id: data.company_id,
      entity_type: 'customer',
      entity_id: data.id,
      action: 'updated',
      description: `Updated customer "${data.name}"`,
      performed_by: data.owner_id || data.created_by
    });
  }

  return data;
};

// CUSTOMER WORK ORDERS & POs (Call-off contracts)
export const getCustomerWorkOrders = async (customerId: string): Promise<CRMCustomerWorkOrder[]> => {
  const { data, error } = await (supabase as any).from('crm_customer_work_orders')
    .select(`
      *,
      customer:crm_customers(id, name, contract_number, contract_title, owner_id)
    `)
    .eq('customer_id', customerId)
    .order('created_at', { ascending: true });

  if (error) {
    console.error('Error fetching customer work orders:', error);
    return [];
  }

  const workOrders = data || [];
  if (workOrders.length > 0) {
    const resolve = await getPersonResolver();
    workOrders.forEach((wo: any) => {
      const repId = wo.employee_id || wo.assigned_to || wo.customer?.owner_id || wo.created_by;
      if (repId) {
        wo.assigned_person = resolve(repId);
      }
      if (wo.created_by) {
        wo.creator = resolve(wo.created_by);
      }
      if (wo.customer?.owner_id) {
        wo.customer_owner = resolve(wo.customer.owner_id);
      }
    });
  }
  return workOrders;
};

export const getAllWorkOrders = async (
  companyId: string,
  userId?: string,
  userRole?: string | null
): Promise<CRMCustomerWorkOrder[]> => {
  let effectiveUserId = userId;
  let effectiveUserRole = userRole;

  if (!effectiveUserId && effectiveUserId !== '') {
    const { data: { user } } = await supabase.auth.getUser();
    effectiveUserId = user?.id;
  }
  if (effectiveUserRole === undefined && effectiveUserId) {
    const { data: profile } = await supabase
      .from('profiles')
      .select('role')
      .eq('id', effectiveUserId)
      .maybeSingle();
    effectiveUserRole = profile?.role || null;
  }

  const isAdmin = checkIsAdmin(effectiveUserRole);

  let query = (supabase as any).from('crm_customer_work_orders')
    .select(`
      *,
      customer:crm_customers(id, name, contract_number, contract_title, owner_id)
    `)
    .eq('company_id', companyId);

  if (!isAdmin && effectiveUserId) {
    const empId = await getLinkedEmployeeId(effectiveUserId);
    const conditions = [
      `created_by.eq.${effectiveUserId}`,
      `assigned_to.eq.${effectiveUserId}`
    ];
    if (empId) {
      conditions.push(`employee_id.eq.${empId}`);
      conditions.push(`assigned_to.eq.${empId}`);
      conditions.push(`created_by.eq.${empId}`);
    }

    // Also include work orders for customers owned by this rep
    try {
      let custQuery = supabase.from('crm_customers').select('id').eq('company_id', companyId);
      const custCond = [`owner_id.eq.${effectiveUserId}`, `created_by.eq.${effectiveUserId}`];
      if (empId) {
        custCond.push(`owner_id.eq.${empId}`);
        custCond.push(`created_by.eq.${empId}`);
      }
      custQuery = custQuery.or(custCond.join(','));
      const { data: ownedCusts } = await custQuery;
      if (ownedCusts && ownedCusts.length > 0) {
        const custIds = ownedCusts.map((c: any) => c.id).filter(Boolean);
        if (custIds.length > 0) {
          conditions.push(`customer_id.in.(${custIds.join(',')})`);
        }
      }
    } catch (e) {
      console.warn('Could not query owned customer IDs for work orders:', e);
    }

    query = query.or(conditions.join(','));
  }

  const { data, error } = await query.order('created_at', { ascending: false });

  if (error) {
    console.error('Error fetching all work orders:', error);
    return [];
  }

  const workOrders = data || [];
  if (workOrders.length > 0) {
    const resolve = await getPersonResolver(companyId);
    workOrders.forEach((wo: any) => {
      const repId = wo.employee_id || wo.assigned_to || wo.customer?.owner_id || wo.created_by;
      if (repId) {
        wo.assigned_person = resolve(repId);
      }
      if (wo.created_by) {
        wo.creator = resolve(wo.created_by);
      }
      if (wo.customer?.owner_id) {
        wo.customer_owner = resolve(wo.customer.owner_id);
      }
    });
  }
  return workOrders;
};

export const createCustomerWorkOrder = async (wo: Partial<CRMCustomerWorkOrder>): Promise<CRMCustomerWorkOrder | null> => {
  if (!wo.customer_id || !wo.wo_number || !wo.description) {
    throw new Error('Customer, PO/WO Number, and Description are required.');
  }

  const { data, error } = await (supabase as any).from('crm_customer_work_orders')
    .insert([wo])
    .select(`
      *,
      customer:crm_customers(id, name, contract_number, contract_title)
    `)
    .single();

  if (error) {
    console.error('Error creating customer work order:', error);
    throw error;
  }
  return data;
};

export const updateCustomerWorkOrder = async (id: string, updates: Partial<CRMCustomerWorkOrder>): Promise<CRMCustomerWorkOrder | null> => {
  const { data, error } = await (supabase as any).from('crm_customer_work_orders')
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select(`
      *,
      customer:crm_customers(id, name, contract_number, contract_title)
    `)
    .maybeSingle();

  if (error) {
    console.error('Error updating customer work order:', error);
    throw error;
  }
  return data;
};

export const deleteCustomerWorkOrder = async (id: string): Promise<boolean> => {
  const { error } = await (supabase as any).from('crm_customer_work_orders')
    .delete()
    .eq('id', id);

  if (error) {
    console.error('Error deleting customer work order:', error);
    return false;
  }
  return true;
};

// OPPORTUNITIES
export const getOpportunities = async (
  userId?: string,
  userRole?: string | null,
  filterOwnerId?: string,
  companyId?: string
): Promise<Opportunity[]> => {
  let effectiveUserId = userId;
  let effectiveUserRole = userRole;
  let effectiveCompanyId = companyId;

  if (!effectiveUserId && effectiveUserId !== '') {
    const { data: { user } } = await supabase.auth.getUser();
    effectiveUserId = user?.id;
  }
  if ((effectiveUserRole === undefined || !effectiveCompanyId) && effectiveUserId) {
    const { data: profile } = await supabase
      .from('profiles')
      .select('role, company_id')
      .eq('id', effectiveUserId)
      .maybeSingle();
    if (effectiveUserRole === undefined) effectiveUserRole = profile?.role || null;
    if (!effectiveCompanyId) effectiveCompanyId = profile?.company_id || undefined;
  }

  const isAdmin = checkIsAdmin(effectiveUserRole);

  let query = (supabase as any).from('crm_opportunities')
    .select(`
        *,
        customer:crm_customers(*),
        stage:org_crm_stages(*)
    `);

  if (effectiveCompanyId) {
    query = query.eq('company_id', effectiveCompanyId);
  }

  if (isAdmin) {
    if (filterOwnerId && filterOwnerId !== 'ALL') {
      query = query.or(`created_by.eq.${filterOwnerId},owner_id.eq.${filterOwnerId}`);
    }
  } else if (effectiveUserId) {
    const empId = await getLinkedEmployeeId(effectiveUserId);
    const conditions = [
      `created_by.eq.${effectiveUserId}`,
      `owner_id.eq.${effectiveUserId}`
    ];
    if (empId) {
      conditions.push(`owner_id.eq.${empId}`);
      conditions.push(`created_by.eq.${empId}`);
    }
    query = query.or(conditions.join(','));
  }

  const { data, error } = await query.order('created_at', { ascending: false });

  if (error) {
    console.error('Error fetching opportunities:', error);
    return [];
  }

  const opps = data || [];
  if (opps.length > 0) {
    const resolve = await getPersonResolver();
    opps.forEach((o: any) => {
      if (o.owner_id) {
        o.owner = resolve(o.owner_id);
      }
      if (o.created_by) {
        o.creator = resolve(o.created_by);
      }
    });
  }

  return opps;
};

const sanitizeOpportunityPayload = (payload: any) => {
  const allowed = [
    'company_id',
    'title',
    'series',
    'customer_id',
    'lead_id',
    'stage_id',
    'status',
    'probability',
    'type',
    'source_id',
    'expected_closing_date',
    'currency',
    'amount',
    'owner_id',
    'created_by'
  ];
  const cleaned: Record<string, any> = {};
  for (const key of allowed) {
    if (key in payload && payload[key] !== undefined) {
      cleaned[key] = payload[key];
    }
  }
  if ('amount' in cleaned) {
    cleaned.amount = (cleaned.amount !== null && cleaned.amount !== '' && !isNaN(Number(cleaned.amount))) ? Number(cleaned.amount) : 0;
  }
  if ('probability' in cleaned) {
    cleaned.probability = (cleaned.probability !== null && cleaned.probability !== '' && !isNaN(Number(cleaned.probability))) ? Number(cleaned.probability) : 0;
  }
  if ('expected_closing_date' in cleaned && !cleaned.expected_closing_date) {
    cleaned.expected_closing_date = null;
  }
  if ('customer_id' in cleaned && !cleaned.customer_id) cleaned.customer_id = null;
  if ('lead_id' in cleaned && !cleaned.lead_id) cleaned.lead_id = null;
  if ('stage_id' in cleaned && !cleaned.stage_id) cleaned.stage_id = null;
  if ('owner_id' in cleaned && !cleaned.owner_id) cleaned.owner_id = null;
  if ('source_id' in cleaned && !cleaned.source_id) cleaned.source_id = null;

  cleaned.updated_at = new Date().toISOString();
  return cleaned;
};

export const createOpportunity = async (opp: Partial<Opportunity>): Promise<Opportunity | null> => {
  const cleaned = sanitizeOpportunityPayload(opp);
  const { data, error } = await (supabase as any).from('crm_opportunities')
    .insert([cleaned])
    .select(`
      *,
      customer:crm_customers(*),
      stage:org_crm_stages(*)
    `)
    .maybeSingle();

  if (error) {
    console.error('Error creating opportunity:', error);
    throw error;
  }

  if (data) {
    await logActivity({
      company_id: data.company_id,
      entity_type: 'opportunity',
      entity_id: data.id,
      action: 'created',
      description: `Created opportunity "${data.title}"${data.customer?.name ? ` for ${data.customer.name}` : ''} (${data.currency || 'QAR'} ${Number(data.amount || 0).toLocaleString()})`,
      performed_by: data.owner_id || data.created_by
    });
  }

  return data;
};

export const updateOpportunity = async (id: string, updates: Partial<Opportunity>): Promise<Opportunity | null> => {
  const cleaned = sanitizeOpportunityPayload(updates);
  const { data, error } = await (supabase as any).from('crm_opportunities')
    .update(cleaned)
    .eq('id', id)
    .select(`
      *,
      customer:crm_customers(*),
      stage:org_crm_stages(*)
    `)
    .maybeSingle();

  if (error) {
    console.error('Error updating opportunity:', error);
    throw error;
  }

  if (data) {
    let action = 'updated';
    let desc = `Updated opportunity "${data.title}"`;
    if (cleaned.status === 'Won' || data.status === 'Won') {
      action = 'won';
      desc = `Closed won opportunity "${data.title}"${data.customer?.name ? ` for ${data.customer.name}` : ''} (${data.currency || 'QAR'} ${Number(data.amount || 0).toLocaleString()})`;
    } else if (cleaned.status === 'Lost' || data.status === 'Lost') {
      action = 'lost';
      desc = `Marked opportunity "${data.title}" as lost`;
    }

    await logActivity({
      company_id: data.company_id,
      entity_type: 'opportunity',
      entity_id: data.id,
      action: action,
      description: desc,
      performed_by: data.owner_id || data.created_by
    });
  }

  return data;
};

// --- CONVERSION FLOW ---

// Lead → Opportunity
export const convertLeadToOpportunity = async (
  lead: Lead,
  companyId: string,
  firstStageId: string,
  ownerId?: string
): Promise<Opportunity | null> => {
  // 1. Create Opportunity from Lead data
  const oppPayload: Partial<Opportunity> = {
    company_id: companyId,
    title: `${lead.organization_name || [lead.first_name, lead.last_name].filter(Boolean).join(' ')} - Opportunity`,
    lead_id: lead.id,
    stage_id: firstStageId,
    status: 'Open',
    probability: 20,
    currency: 'QAR',
    amount: lead.annual_revenue || 0,
    owner_id: ownerId || lead.lead_owner_id,
    created_by: ownerId || lead.created_by || lead.lead_owner_id,
    type: 'Sales',
  };

  const newOpp = await createOpportunity(oppPayload);
  if (!newOpp) return null;

  // 2. Mark Lead as Converted
  await updateLead(lead.id, {
    status: 'Converted',
    is_converted: true,
    converted_opportunity_id: newOpp.id,
  } as any);

  return newOpp;
};

// Inspect single Lead by ID
export const getLeadById = async (leadId: string): Promise<Lead | null> => {
  if (!leadId) return null;
  const { data, error } = await (supabase as any)
    .from('crm_leads')
    .select('*')
    .eq('id', leadId)
    .maybeSingle();
  if (error || !data) return null;
  return {
    ...data,
    name: [data.first_name, data.last_name].filter(Boolean).join(' ') || data.organization_name || 'Lead',
    company: data.organization_name,
  };
};

// Duplicate detection for Opportunity -> Lead creation
export const findPotentialDuplicateLeads = async (
  companyId: string,
  criteria: { organization_name?: string; email?: string; phone?: string; first_name?: string }
): Promise<Lead[]> => {
  if (!companyId) return [];
  const orFilters: string[] = [];
  if (criteria.email && criteria.email.trim()) {
    orFilters.push(`email.ilike.${criteria.email.trim()}`);
  }
  if (criteria.phone && criteria.phone.trim()) {
    orFilters.push(`phone.eq.${criteria.phone.trim()}`);
    orFilters.push(`mobile.eq.${criteria.phone.trim()}`);
  }
  if (criteria.organization_name && criteria.organization_name.trim()) {
    orFilters.push(`organization_name.ilike.%${criteria.organization_name.trim()}%`);
  }
  if (criteria.first_name && criteria.first_name.trim()) {
    orFilters.push(`first_name.ilike.%${criteria.first_name.trim()}%`);
  }

  if (orFilters.length === 0) return [];
  const { data, error } = await (supabase as any)
    .from('crm_leads')
    .select('*')
    .eq('company_id', companyId)
    .or(orFilters.join(','))
    .order('created_at', { ascending: false })
    .limit(10);

  if (error || !data) return [];
  return data.map((l: any) => ({
    ...l,
    name: [l.first_name, l.last_name].filter(Boolean).join(' ') || l.organization_name || 'Lead',
    company: l.organization_name,
  }));
};

// Bidirectional Link: Existing Lead <-> Opportunity
export const linkExistingLeadToOpportunity = async (
  oppId: string,
  leadId: string,
  companyId: string,
  options?: { moveToStageId?: string }
): Promise<boolean> => {
  const oppPatch: any = { lead_id: leadId, updated_at: new Date().toISOString() };
  if (options?.moveToStageId) {
    oppPatch.stage_id = options.moveToStageId;
  }

  const { error: oppErr } = await (supabase as any)
    .from('crm_opportunities')
    .update(oppPatch)
    .eq('id', oppId)
    .eq('company_id', companyId);

  if (oppErr) throw oppErr;

  const { error: leadErr } = await (supabase as any)
    .from('crm_leads')
    .update({ converted_opportunity_id: oppId, updated_at: new Date().toISOString() })
    .eq('id', leadId)
    .eq('company_id', companyId);

  if (leadErr) throw leadErr;

  await Promise.all([
    logActivity({
      company_id: companyId,
      entity_type: 'opportunity' as any,
      entity_id: oppId,
      action: 'linked_to_lead',
      description: `Linked opportunity to existing lead (${leadId.slice(0, 8).toUpperCase()})`,
    }),
    logActivity({
      company_id: companyId,
      entity_type: 'lead' as any,
      entity_id: leadId,
      action: 'linked_to_opportunity',
      description: `Linked lead to opportunity (${oppId.slice(0, 8).toUpperCase()})`,
    }),
  ]);

  return true;
};

// Opportunity -> Create New Lead & Bidirectionally Link
export const createLeadFromOpportunity = async (
  opp: Opportunity,
  leadInput: {
    first_name: string;
    last_name?: string;
    organization_name?: string;
    email?: string;
    phone?: string;
    industry?: string;
    website?: string;
    annual_revenue?: number;
    qualification_notes?: string;
    status?: string;
    lead_owner_id?: string;
  },
  companyId: string,
  options?: { moveToStageId?: string; createdByUserId?: string }
): Promise<Lead | null> => {
  const newLead = await createLead({
    company_id: companyId,
    first_name: leadInput.first_name?.trim() || opp.title || 'New Lead',
    last_name: leadInput.last_name?.trim() || undefined,
    organization_name: leadInput.organization_name?.trim() || opp.customer?.name || undefined,
    email: leadInput.email?.trim() || undefined,
    phone: leadInput.phone?.trim() || undefined,
    industry: leadInput.industry?.trim() || undefined,
    website: leadInput.website?.trim() || undefined,
    annual_revenue: leadInput.annual_revenue ?? opp.amount ?? 0,
    qualification_notes: leadInput.qualification_notes?.trim() || `Created from Opportunity: ${opp.title}`,
    status: (leadInput.status as any) || 'New',
    is_converted: false,
    converted_opportunity_id: opp.id,
    converted_customer_id: opp.customer_id || undefined,
    lead_owner_id: leadInput.lead_owner_id || opp.owner_id || options?.createdByUserId,
    created_by: options?.createdByUserId || opp.created_by,
  } as any);

  if (!newLead) return null;

  const oppPatch: any = { lead_id: newLead.id, updated_at: new Date().toISOString() };
  if (options?.moveToStageId) {
    oppPatch.stage_id = options.moveToStageId;
  }

  const { error: oppUpdErr } = await (supabase as any)
    .from('crm_opportunities')
    .update(oppPatch)
    .eq('id', opp.id)
    .eq('company_id', companyId);

  if (oppUpdErr) throw oppUpdErr;

  await logActivity({
    company_id: companyId,
    entity_type: 'opportunity' as any,
    entity_id: opp.id,
    action: 'created_lead',
    description: `Created & linked Lead "${[newLead.first_name, newLead.last_name].filter(Boolean).join(' ')}" from Opportunity "${opp.title}"`,
  });

  return newLead;
};

// Opportunity → Customer (Won)
export const convertOpportunityToCustomer = async (
  opp: Opportunity,
  companyId: string,
  ownerId?: string
): Promise<Customer | null> => {
  // 1. Create Customer from Opportunity data
  const custPayload: Partial<Customer> = {
    company_id: companyId,
    name: opp.title.replace(/ - Opportunity$/, ''),
    customer_type: 'Company',
    lifecycle_stage: 'Converted from Opportunity',
    status: 'Active',
    owner_id: ownerId || opp.owner_id,
    created_by: ownerId || opp.created_by || opp.owner_id,
    // If opportunity has customer data already, use it
    primary_email: opp.customer?.primary_email,
    primary_phone: opp.customer?.primary_phone,
    industry: opp.customer?.industry,
    website: opp.customer?.website,
  };

  const newCust = await createCustomer(custPayload);
  if (!newCust) return null;

  // 2. Mark Opportunity as Won and link to customer
  const wonStageId = (opp as any).stage_id;
  await updateOpportunity(opp.id, {
    status: 'Won',
    customer_id: newCust.id,
    ...(wonStageId ? { stage_id: wonStageId } : {})
  } as any);

  // 3. If this opp was from a lead, update the lead too
  if (opp.lead_id) {
    await (supabase as any)
      .from('crm_leads')
      .update({ converted_customer_id: newCust.id })
      .eq('id', opp.lead_id);
  }

  return newCust;
};

// DEALS (Legacy / To be migrated)
export const getDeals = async (userId?: string, userRole?: string | null, companyId?: string): Promise<Deal[]> => {
  try {
    const isAdmin = checkIsAdmin(userRole);
    let legacyQuery = (supabase as any).from('crm_deals').select('*');
    if (companyId) {
      legacyQuery = legacyQuery.eq('company_id', companyId);
    }
    if (!isAdmin && userId) {
      const empId = await getLinkedEmployeeId(userId);
      const cond = [`created_by.eq.${userId}`, `owner_id.eq.${userId}`];
      if (empId) {
        cond.push(`created_by.eq.${empId}`, `owner_id.eq.${empId}`);
      }
      legacyQuery = legacyQuery.or(cond.join(','));
    }

    const [opps, legacyDealsRes] = await Promise.all([
      getOpportunities(userId, userRole, undefined, companyId),
      (async () => {
        const { data } = await legacyQuery.order('created_at', { ascending: false });
        return data || [];
      })()
    ]);

    const oppDeals: Deal[] = (opps || []).map((opp: any) => ({
      id: opp.id,
      title: opp.title || opp.name || 'Opportunity',
      value: Number(opp.amount || opp.value || 0),
      company: opp.customer?.name || opp.company || 'N/A',
      company_id: opp.company_id || '',
      currency: opp.currency || 'QAR',
      stage: opp.stage?.name || (opp.stage_id === '10000000-0000-0000-0000-000000000004' ? 'Won' : 'Qualification'),
      stage_id: opp.stage_id,
      owner_id: opp.owner_id,
      created_by: opp.created_by,
      created_at: opp.created_at,
      status: opp.status || 'Active'
    }));

    return [...oppDeals, ...legacyDealsRes];
  } catch (err) {
    console.error('Error fetching merged deals/opportunities:', err);
    return [];
  }
};

export const createDeal = async (deal: Partial<Deal>): Promise<Deal | null> => {
  console.log('Creating deal payload:', deal);
  const { data, error } = await (supabase as any).from('crm_deals')
    .insert([deal])
    .select();

  if (error) {
    console.error('Error creating deal (Supabase):', JSON.stringify(error, null, 2));
    return null;
  }

  const createdDeal = data?.[0] || null;

  // Log Activity
  if (createdDeal) {
    await logActivity({
      entity_type: 'DEAL',
      entity_id: createdDeal.id.toString(),
      action: 'CREATED',
      description: `Deal '${createdDeal.title}' created with value ${createdDeal.value}`
    });
  }

  return createdDeal;
};

// WORKFLOW HELPERS
export const checkWorkflowAvailability = async (companyId: string): Promise<string | null> => {
  const { data, error } = await (supabase as any).from('workflows')
    .select('id')
    .eq('module', 'CRM')
    .eq('trigger_type', 'DEAL_APPROVAL')
    .eq('is_active', true)
    .single();

  if (error || !data) return null;
  return data.id;
};

export const updateDealStage = async (id: number, stage_id: string, company_id?: string, owner_id?: string): Promise<{ success: boolean, pendingApproval?: boolean }> => {
  // 1. Check if a workflow applies
  let workflowId = null;
  if (company_id) {
    workflowId = await checkWorkflowAvailability(company_id);
  }

  // 2. If workflow exists, create a request instead of updating
  if (workflowId && owner_id) {
    const { error: wfError } = await supabase.rpc('rpc_submit_workflow_request', {
      p_workflow_id: workflowId,
      p_source_id: id.toString(),
      p_requester_id: owner_id // In a real app, this should be the current user's ID
    });

    if (!wfError) {
      // Set the pending target stage on the deal so UI knows
      await (supabase as any)
        .from('crm_deals')
        .update({ pending_target_stage_id: stage_id })
        .eq('id', id);

      return { success: true, pendingApproval: true };
    } else {
      console.error('Workflow submission failed', wfError);
      // Fallback to normal update if workflow fails? checking policy... no, secure default is fail.
      return { success: false };
    }
  }

  // 3. Normal Update
  const { error } = await (supabase as any).from('crm_deals')
    .update({ stage_id: stage_id, pending_target_stage_id: null }) // Clear pending if any
    .eq('id', id);

  if (error) {
    console.error('Error updating deal:', error);
    return { success: false };
  }
  // Log Activity
  const stageName = (await getStages()).find(s => s.id === stage_id)?.name;
  await logActivity({
    entity_type: 'DEAL',
    entity_id: id.toString(),
    action: 'STAGE_CHANGED',
    description: `Deal moved to stage ${stageName || stage_id}`
  });

  return { success: true };
};

// CONTACTS
export const getContacts = async (companyId?: string, userId?: string, userRole?: string | null): Promise<Contact[]> => {
  let query = (supabase as any).from('crm_contacts')
    .select(`
        *,
        assignee:employees(*)
    `);

  if (companyId) {
    query = query.eq('company_id', companyId);
  }
  const isAdmin = checkIsAdmin(userRole);
  if (!isAdmin && userId) {
    const empId = await getLinkedEmployeeId(userId);
    const cond = [`created_by.eq.${userId}`, `assigned_to.eq.${userId}`];
    if (empId) {
      cond.push(`created_by.eq.${empId}`, `assigned_to.eq.${empId}`);
    }
    query = query.or(cond.join(','));
  }

  const { data, error } = await query.order('created_at', { ascending: false });

  if (error) {
    console.error('Error fetching contacts:', error);
    return [];
  }
  return data || [];
};

export const createContact = async (contact: Partial<Contact>): Promise<Contact | null> => {
  const { data, error } = await (supabase as any).from('crm_contacts')
    .insert([contact])
    .select()
    .maybeSingle();

  if (error) {
    console.error('Error creating contact:', error);
    return null;
  }

  // Log Activity
  if (data) {
    await logActivity({
      entity_type: 'CONTACT',
      entity_id: data.id.toString(),
      action: 'CREATED',
      description: `Contact '${data.name}' created`
    });
  }
  return data;
};

// TASKS
export const getTasks = async (): Promise<Task[]> => {
  const filter = await getAccessFilter();
  let query = (supabase as any).from('crm_tasks')
    .select(`
        *,
        status_details:org_task_status(*),
        priority_details:org_task_priority(*),
        assignee:employees(*)
    `);

  if (filter.isSalesRep && filter.userId) {
    query = query.eq('owner_id', filter.userId);
  }

  const { data, error } = await query.order('due_date', { ascending: true });

  if (error) {
    console.error('Error fetching tasks:', error);
    return [];
  }
  return data || [];
};

export const createTask = async (task: Partial<Task>): Promise<Task | null> => {
  // For tasks, we need to handle reference IDs for status and priority
  // This helper assumes 'task' might contain direct 'status_id' etc. 
  // If the UI sends raw strings, we need lookup. But let's assume UI sends IDs for V1.2
  const { data, error } = await (supabase as any).from('crm_tasks')
    .insert([task])
    .select()
    .maybeSingle();

  if (error) {
    console.error('Error creating task:', error);
    return null;
  }

  // Log Activity
  if (data) {
    await logActivity({
      entity_type: 'TASK',
      entity_id: data.id.toString(),
      action: 'CREATED',
      description: `Task '${data.title}' created`
    });
  }
  return data;
};

// --- AI Functions (Edge Function Calls) ---

export const analyzeLead = async (contact: Contact): Promise<LeadAnalysis | null> => {
  try {
    const { data, error } = await supabase.functions.invoke('gemini-ai', {
      body: { action: 'analyze-lead', payload: { contact } }
    });

    if (error) throw error;
    if (!data) return null;

    // Edge function returns the JSON object directly
    return data as LeadAnalysis;
  } catch (error) {
    console.error("AI Analysis Failed (Edge):", error);
    return { score: 50, reasoning: "AI Service Unavailable (Check Edge Function)", suggestedAction: "Manual review required" };
  }
};

export const generatePipelineInsight = async (deals: Deal[]): Promise<string> => {
  try {
    const totalValue = deals.reduce((sum, d) => sum + (d.value || 0), 0);
    // Note: Assuming 'WON' stage name logic. Better to filter by stage type or specific ID if known.
    // For V1.2 we'll check if stage name is 'WON' via the joined object if available, or just fallback.
    // Since we joined stage, d.stage is an object now.
    const wonValue = deals.filter(d => d.stage?.name === 'WON').reduce((sum, d) => sum + (d.value || 0), 0);
    const openDeals = deals.filter(d => d.stage?.name !== 'WON').length;

    const payload = {
      stats: { totalValue, wonValue, openDeals }
    };

    const { data, error } = await supabase.functions.invoke('gemini-ai', {
      body: { action: 'pipeline-insight', payload }
    });

    if (error) throw error;
    return typeof data === 'string' ? data : JSON.stringify(data);

  } catch (error) {
    console.warn("Insight Generation Failed:", error);
    return "Pipeline analysis unavailable.";
  }
};

export const draftEmail = async (contact: Contact): Promise<string> => {
  try {
    const { data, error } = await supabase.functions.invoke('gemini-ai', {
      body: { action: 'draft-email', payload: { contact } }
    });

    if (error) throw error;
    return typeof data === 'string' ? data : "";
  } catch (error) {
    return "Error drafting email.";
  }
};

// --- NEW V1.2 SERVICES (Documents & Activities) ---

// DOCUMENTS
export const getDocuments = async (): Promise<CRMDocument[]> => {
  const { data, error } = await (supabase as any).from('crm_documents')
    .select(`*, uploader:employees(*)`)
    .order('created_at', { ascending: false });

  if (error) {
    console.error('Error fetching documents:', error);
    return [];
  }
  return data || [];
};

export const createDocument = async (doc: Partial<CRMDocument>): Promise<CRMDocument | null> => {
  const { data, error } = await (supabase as any).from('crm_documents')
    .insert([doc])
    .select()
    .maybeSingle();

  if (error) {
    console.error('Error creating document:', error);
    return null;
  }

  // Log Upload
  if (data) {
    await logActivity({
      entity_type: data.related_type,
      entity_id: data.related_id.toString(),
      action: 'DOCUMENT_UPLOADED',
      description: `Document '${data.name}' uploaded`
    });
  }

  return data;
};

// ACTIVITIES
export const getActivities = async (): Promise<CRMActivity[]> => {
  const filter = await getAccessFilter();
  let query = (supabase as any).from('crm_activity_log')
    .select(`*, performer:employees(*)`);

  if (filter.isSalesRep && (filter.userId || filter.employeeId)) {
    const actConds = [];
    if (filter.userId) actConds.push(`performed_by.eq.${filter.userId}`);
    if (filter.employeeId) actConds.push(`performed_by.eq.${filter.employeeId}`);
    if (actConds.length > 0) {
      query = query.or(actConds.join(','));
    }
  }

  const { data, error } = await query
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) {
    console.error('Error fetching activities:', error);
    return [];
  }

  const resolver = await getPersonResolver();
  const activities = (data || []).map((act: any) => {
    let perf = act.performer;
    if (!perf || !perf.name) {
      const resolved = resolver(act.performed_by);
      if (resolved) {
        perf = {
          id: resolved.id,
          name: resolved.name,
          email: resolved.email
        };
      }
    }
    return {
      ...act,
      performer: perf
    };
  });

  return activities;
};

export async function logActivity(activity: Partial<CRMActivity>): Promise<void> {
  // crm_activity_log.performed_by references public.employees(id)
  let performerId = activity.performed_by;
  if (performerId) {
    const mapped = await getLinkedEmployeeId(performerId);
    if (mapped) {
      performerId = mapped;
    } else {
      const { data: empDirect } = await (supabase as any)
        .from('employees')
        .select('id')
        .eq('id', performerId)
        .maybeSingle();
      if (!empDirect) performerId = undefined;
    }
  }
  if (!performerId) {
    const { data: { user } } = await supabase.auth.getUser();
    if (user) {
      performerId = await getLinkedEmployeeId(user.id);
      if (!performerId) {
        const { data: prof } = await supabase.from('profiles').select('employee_id').eq('id', user.id).maybeSingle();
        if (prof?.employee_id) {
          performerId = prof.employee_id;
        }
      }
    }
  }

  const { error } = await (supabase as any).from('crm_activity_log').insert([{
    ...activity,
    performed_by: performerId || null
  }]);

  if (error) console.error('Error logging activity:', error);
};

export const getUserRole = async (): Promise<string | null> => {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;

  const { data, error } = await (supabase as any).from('employees')
    .select(`
            role:roles(name)
        `)
    .eq('profile_id', user.id)
    .maybeSingle();

  if (error || !data || !data.role) return null;

  // Supabase returns array if relational, but .single() on employee + object relation means role should be object
  // However, if roles() returns an array (one-to-many potentially), we handle it.
  // Given schema, employee -> role is Many-to-One, so it returns single object if not array mode.
  // Casting safely.
  return (data.role as any).name;
};

// --- ITEMS ---
import type { CRMItem, CRMQuotation, CRMQuotationLine, CRMSalesInvoice, CRMSalesInvoiceLine, CRMDeliveryNote, CRMDeliveryNoteLine, CRMAttachment } from './types';

export const getItems = async (): Promise<CRMItem[]> => {
  const { data, error } = await (supabase as any).from('item_master')
    .select('*')
    .order('name');
  if (error) { console.error('Error fetching items:', error); return []; }
  return data || [];
};

export const createItem = async (item: Partial<CRMItem>): Promise<CRMItem | null> => {
  const { data, error } = await (supabase as any).from('item_master').insert([item]).select().maybeSingle();
  if (error) { console.error('Error creating item:', error); return null; }
  return data;
};

export const updateItem = async (id: string, updates: Partial<CRMItem>): Promise<CRMItem | null> => {
  const { data, error } = await (supabase as any).from('item_master').update(updates).eq('id', id).select().maybeSingle();
  if (error) { console.error('Error updating item:', error); return null; }
  return data;
};

export const importItems = async (itemsList: Partial<CRMItem>[]): Promise<boolean> => {
  const { error } = await (supabase as any).from('item_master').insert(itemsList);
  if (error) {
    console.error('Error importing items:', error);
    return false;
  }
  return true;
};

// --- QUOTATIONS ---
export const getQuotations = async (companyId?: string, userId?: string, userRole?: string | null): Promise<CRMQuotation[]> => {
  let query = (supabase as any).from('crm_quotations')
    .select('*, customer:crm_customers(*)');
  if (companyId) {
    query = query.eq('company_id', companyId);
  }
  const isAdmin = checkIsAdmin(userRole);
  if (!isAdmin && userId) {
    const empId = await getLinkedEmployeeId(userId);
    const cond = [`created_by.eq.${userId}`, `owner_id.eq.${userId}`];
    if (empId) {
      cond.push(`created_by.eq.${empId}`, `owner_id.eq.${empId}`);
    }
    query = query.or(cond.join(','));
  }
  const { data, error } = await query.order('created_at', { ascending: false });
  if (error) { console.error('Error fetching quotations:', error); return []; }
  return data || [];
};

export const getQuotation = async (id: string): Promise<CRMQuotation | null> => {
  const { data, error } = await (supabase as any).from('crm_quotations')
    .select('*, customer:crm_customers(*)')
    .eq('id', id)
    .maybeSingle();
  if (error) { console.error('Error fetching quotation:', error); return null; }
  return data;
};

export const getQuotationLines = async (quotationId: string): Promise<CRMQuotationLine[]> => {
  const { data, error } = await (supabase as any).from('crm_quotation_lines')
    .select('*')
    .eq('quotation_id', quotationId)
    .order('sort_order');
  if (error) { console.error('Error fetching quotation lines:', error); return []; }
  return data || [];
};

export const createQuotation = async (quot: Partial<CRMQuotation>): Promise<CRMQuotation | null> => {
  const { data, error } = await (supabase as any).from('crm_quotations').insert([quot]).select().maybeSingle();
  if (error) { console.error('Error creating quotation:', error); return null; }
  return data;
};

export const updateQuotation = async (id: string, updates: Partial<CRMQuotation>): Promise<CRMQuotation | null> => {
  const { data, error } = await (supabase as any).from('crm_quotations').update(updates).eq('id', id).select().maybeSingle();
  if (error) { console.error('Error updating quotation:', error); return null; }
  return data;
};

export const saveQuotationLines = async (quotationId: string, lines: CRMQuotationLine[]): Promise<boolean> => {
  try {
    const { data: rpcRes, error: rpcErr } = await (supabase.rpc as any)('rpc_save_crm_quotation_lines', {
      p_quotation_id: quotationId,
      p_lines: lines
    });
    if (!rpcErr && rpcRes?.success) return true;
    if (rpcErr) console.warn('rpc_save_crm_quotation_lines notice, falling back:', rpcErr.message);
  } catch (e) {
    console.warn('rpc_save_crm_quotation_lines exception, falling back:', e);
  }

  // Fallback: Delete existing lines, then insert new
  await (supabase as any).from('crm_quotation_lines').delete().eq('quotation_id', quotationId);
  if (lines.length === 0) return true;
  const toInsert = lines.map((l, i) => ({ ...l, quotation_id: quotationId, sort_order: i, id: undefined, amount: undefined }));
  const { error } = await (supabase as any).from('crm_quotation_lines').insert(toInsert);
  if (error) { console.error('Error saving quotation lines:', error); return false; }
  return true;
};

// --- SALES INVOICES ---
export const getSalesInvoices = async (companyId?: string, userId?: string, userRole?: string | null): Promise<CRMSalesInvoice[]> => {
  let query = (supabase as any).from('crm_sales_invoices')
    .select('*, customer:crm_customers(*)');
  if (companyId) {
    query = query.eq('company_id', companyId);
  }
  const isAdmin = checkIsAdmin(userRole);
  if (!isAdmin && userId) {
    const empId = await getLinkedEmployeeId(userId);
    const cond = [`created_by.eq.${userId}`, `owner_id.eq.${userId}`];
    if (empId) {
      cond.push(`created_by.eq.${empId}`, `owner_id.eq.${empId}`);
    }
    query = query.or(cond.join(','));
  }
  const { data, error } = await query.order('created_at', { ascending: false });
  if (error) { console.error('Error fetching invoices:', error); return []; }
  return data || [];
};

export const createSalesInvoice = async (inv: Partial<CRMSalesInvoice>): Promise<CRMSalesInvoice | null> => {
  const { data, error } = await (supabase as any).from('crm_sales_invoices').insert([inv]).select().maybeSingle();
  if (error) { console.error('Error creating invoice:', error); return null; }
  return data;
};

export const updateSalesInvoice = async (id: string, updates: Partial<CRMSalesInvoice>): Promise<CRMSalesInvoice | null> => {
  const { data, error } = await (supabase as any).from('crm_sales_invoices').update(updates).eq('id', id).select().maybeSingle();
  if (error) { console.error('Error updating invoice:', error); return null; }
  return data;
};

export const getSalesInvoiceLines = async (invoiceId: string): Promise<CRMSalesInvoiceLine[]> => {
  const { data, error } = await (supabase as any).from('crm_sales_invoice_lines').select('*').eq('invoice_id', invoiceId).order('sort_order');
  if (error) return [];
  return data || [];
};

export const saveSalesInvoiceLines = async (invoiceId: string, lines: CRMSalesInvoiceLine[]): Promise<boolean> => {
  try {
    const { data: rpcRes, error: rpcErr } = await (supabase.rpc as any)('rpc_save_crm_sales_invoice_lines', {
      p_invoice_id: invoiceId,
      p_lines: lines
    });
    if (!rpcErr && rpcRes?.success) return true;
    if (rpcErr) console.warn('rpc_save_crm_sales_invoice_lines notice, falling back:', rpcErr.message);
  } catch (e) {
    console.warn('rpc_save_crm_sales_invoice_lines exception, falling back:', e);
  }

  await (supabase as any).from('crm_sales_invoice_lines').delete().eq('invoice_id', invoiceId);
  if (lines.length === 0) return true;
  const toInsert = lines.map((l, i) => ({ ...l, invoice_id: invoiceId, sort_order: i, id: undefined, amount: undefined }));
  const { error } = await (supabase as any).from('crm_sales_invoice_lines').insert(toInsert);
  if (error) { console.error('Error saving invoice lines:', error); return false; }
  return true;
};

// --- DELIVERY NOTES ---
export const getDeliveryNotes = async (companyId?: string, userId?: string, userRole?: string | null): Promise<CRMDeliveryNote[]> => {
  let query = (supabase as any).from('crm_delivery_notes')
    .select('*, customer:crm_customers(*)');
  if (companyId) {
    query = query.eq('company_id', companyId);
  }
  const isAdmin = checkIsAdmin(userRole);
  if (!isAdmin && userId) {
    const empId = await getLinkedEmployeeId(userId);
    const cond = [`created_by.eq.${userId}`, `owner_id.eq.${userId}`];
    if (empId) {
      cond.push(`created_by.eq.${empId}`, `owner_id.eq.${empId}`);
    }
    query = query.or(cond.join(','));
  }
  const { data, error } = await query.order('created_at', { ascending: false });
  if (error) { console.error('Error fetching delivery notes:', error); return []; }
  return data || [];
};

export const createDeliveryNote = async (dn: Partial<CRMDeliveryNote>): Promise<CRMDeliveryNote | null> => {
  const { data, error } = await (supabase as any).from('crm_delivery_notes').insert([dn]).select().maybeSingle();
  if (error) { console.error('Error creating delivery note:', error); return null; }
  return data;
};

export const updateDeliveryNote = async (id: string, updates: Partial<CRMDeliveryNote>): Promise<CRMDeliveryNote | null> => {
  const { data, error } = await (supabase as any).from('crm_delivery_notes').update(updates).eq('id', id).select().maybeSingle();
  if (error) { console.error('Error updating delivery note:', error); return null; }
  return data;
};

export const getDeliveryNoteLines = async (dnId: string): Promise<CRMDeliveryNoteLine[]> => {
  const { data, error } = await (supabase as any).from('crm_delivery_note_lines').select('*').eq('delivery_note_id', dnId).order('sort_order');
  if (error) return [];
  return data || [];
};

export const saveDeliveryNoteLines = async (dnId: string, lines: CRMDeliveryNoteLine[]): Promise<boolean> => {
  try {
    const { data: rpcRes, error: rpcErr } = await (supabase.rpc as any)('rpc_save_crm_delivery_note_lines', {
      p_delivery_note_id: dnId,
      p_lines: lines
    });
    if (!rpcErr && rpcRes?.success) return true;
    if (rpcErr) console.warn('rpc_save_crm_delivery_note_lines notice, falling back:', rpcErr.message);
  } catch (e) {
    console.warn('rpc_save_crm_delivery_note_lines exception, falling back:', e);
  }

  await (supabase as any).from('crm_delivery_note_lines').delete().eq('delivery_note_id', dnId);
  if (lines.length === 0) return true;
  const toInsert = lines.map((l, i) => ({ ...l, delivery_note_id: dnId, sort_order: i, id: undefined }));
  const { error } = await (supabase as any).from('crm_delivery_note_lines').insert(toInsert);
  if (error) { console.error('Error saving DN lines:', error); return false; }
  return true;
};

// --- ATTACHMENTS ---
export const getAttachments = async (module: string, recordId: string): Promise<CRMAttachment[]> => {
  const { data, error } = await (supabase as any).from('crm_attachments')
    .select('*')
    .eq('module', module)
    .eq('record_id', recordId)
    .order('created_at', { ascending: false });
  if (error) return [];
  return data || [];
};

export const uploadAttachment = async (
  companyId: string,
  module: string,
  recordId: string,
  file: File,
  userId?: string
): Promise<CRMAttachment> => {
  const path = `crm/${companyId}/${module}/${recordId}/${Date.now()}_${file.name}`;
  const { error: uploadErr } = await supabase.storage.from('attachments').upload(path, file);
  if (uploadErr) {
    console.error('Upload error:', uploadErr);
    throw new Error(`Failed to upload attachment "${file.name}": ${uploadErr.message}`);
  }
  const { data: urlData } = supabase.storage.from('attachments').getPublicUrl(path);
  const { data, error } = await (supabase as any).from('crm_attachments').insert([{
    company_id: companyId,
    module,
    record_id: recordId,
    file_name: file.name,
    file_url: urlData.publicUrl,
    file_size: file.size,
    file_type: file.type,
    uploaded_by: userId
  }]).select().maybeSingle();
  if (error) {
    console.error('Error saving attachment:', error);
    throw new Error(`Failed to save attachment metadata: ${error.message}`);
  }
  return data;
};

export const deleteAttachment = async (id: string, fileUrl: string): Promise<boolean> => {
  // Extract path from URL for storage deletion
  const path = fileUrl.split('/storage/v1/object/public/attachments/')[1];
  if (path) await supabase.storage.from('attachments').remove([path]);
  const { error } = await (supabase as any).from('crm_attachments').delete().eq('id', id);
  return !error;
};

// --- CONVERSION: Quotation → Invoice ---
export const convertQuotationToInvoice = async (quotation: CRMQuotation, companyId: string, ownerId?: string): Promise<CRMSalesInvoice | null> => {
  // 1. Guard against duplicate conversion
  const { data: existingInv } = await (supabase as any)
    .from('crm_sales_invoices')
    .select('id, invoice_number')
    .eq('quotation_id', quotation.id)
    .maybeSingle();

  if (existingInv) {
    throw new Error(`This quotation has already been converted to Invoice #${existingInv.invoice_number || existingInv.id}.`);
  }

  // 2. Try atomic conversion RPC
  try {
    const { data: rpcRes, error: rpcErr } = await (supabase.rpc as any)('rpc_convert_quotation_to_invoice', {
      p_quotation_id: quotation.id,
      p_owner_id: ownerId || null
    });
    if (!rpcErr && rpcRes?.success && rpcRes?.invoice_id) {
      const { data: createdInv } = await (supabase as any)
        .from('crm_sales_invoices')
        .select('*, customer:crm_customers(*)')
        .eq('id', rpcRes.invoice_id)
        .maybeSingle();
      return createdInv || null;
    }
    if (rpcErr) console.warn('rpc_convert_quotation_to_invoice notice, falling back:', rpcErr.message);
  } catch (e) {
    console.warn('rpc_convert_quotation_to_invoice exception, falling back:', e);
  }

  // 3. Client fallback
  const lines = await getQuotationLines(quotation.id);
  const inv = await createSalesInvoice({
    company_id: companyId,
    customer_id: quotation.customer_id,
    quotation_id: quotation.id,
    currency: quotation.currency,
    subtotal: quotation.subtotal,
    tax_amount: quotation.tax_amount,
    discount_amount: quotation.discount_amount,
    grand_total: quotation.grand_total,
    terms_and_conditions: quotation.terms_and_conditions,
    notes: quotation.notes,
    owner_id: ownerId,
    status: 'Unpaid',
  });
  if (!inv) return null;
  const invLines = lines.map(l => ({
    item_id: l.item_id,
    item_name: l.item_name,
    description: l.description,
    quantity: l.quantity,
    rate: l.rate,
    discount_percent: l.discount_percent,
    tax_percent: l.tax_percent,
  })) as CRMSalesInvoiceLine[];
  await saveSalesInvoiceLines(inv.id, invLines);
  await updateQuotation(quotation.id, { status: 'Accepted' } as any);
  return inv;
};

// --- CONVERSION: Invoice → Delivery Note ---
export const convertInvoiceToDeliveryNote = async (invoice: CRMSalesInvoice, companyId: string, ownerId?: string): Promise<CRMDeliveryNote | null> => {
  // Guard against duplicate conversion
  const { data: existingDn } = await (supabase as any)
    .from('crm_delivery_notes')
    .select('id, delivery_note_number')
    .eq('invoice_id', invoice.id)
    .maybeSingle();

  if (existingDn) {
    throw new Error(`This invoice has already been converted to Delivery Note #${existingDn.delivery_note_number || existingDn.id}.`);
  }

  const lines = await getSalesInvoiceLines(invoice.id);
  const dn = await createDeliveryNote({
    company_id: companyId,
    customer_id: invoice.customer_id,
    invoice_id: invoice.id,
    quotation_id: invoice.quotation_id,
    owner_id: ownerId,
    status: 'Pending',
  });
  if (!dn) return null;
  const dnLines = lines.map(l => ({
    item_id: l.item_id,
    item_name: l.item_name,
    description: l.description,
    quantity_ordered: l.quantity,
    quantity_delivered: 0,
    uom: '',
  })) as CRMDeliveryNoteLine[];
  await saveDeliveryNoteLines(dn.id, dnLines);
  return dn;
};

