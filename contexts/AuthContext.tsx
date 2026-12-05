import React, { createContext, useContext, useEffect, useState, useRef, useCallback } from 'react';
import { supabase } from '../lib/supabase';
import { Session, User } from '@supabase/supabase-js';


interface AuthContextType {
    session: Session | null;
    user: User | null;
    loading: boolean;
    signOut: () => Promise<void>;
    currentCompanyId: string | null;
    selectCompany: (companyId: string) => void;
    userRole: string | null;
    userEmployeeId: string | null;
    permissions: string[];
    hasPermission: (permission: string) => boolean;
    isViewOnly: boolean;
    canEdit: boolean;
    canDelete: boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider = ({ children }: { children: React.ReactNode }) => {
    const [session, setSession] = useState<Session | null>(null);
    const [user, setUser] = useState<User | null>(null);
    const [loading, setLoading] = useState(true);
    const [currentCompanyId, setCurrentCompanyId] = useState<string | null>(null);
    const [userRole, setUserRole] = useState<string | null>(null);
    const [userEmployeeId, setUserEmployeeId] = useState<string | null>(null);
    const [permissions, setPermissions] = useState<string[]>([]);

    const fetchUserRoleAndPermissions = async (userId: string, roleNameOverride?: string) => {
        try {
            let roleName = roleNameOverride;
            let resolvedCompId: string | undefined = currentCompanyId || undefined;

            if (!roleName) {
                const { data: profile, error: profileError } = await supabase
                    .from('profiles')
                    .select('role, company_id, employee_id')
                    .eq('id', userId)
                    .maybeSingle();

                if (profile?.employee_id) {
                    setUserEmployeeId(profile.employee_id);
                }

                // Auto-hydrate company_id if not currently active
                if (profile?.company_id) {
                    resolvedCompId = profile.company_id;
                }
                if (!resolvedCompId) {
                    const { data: uca } = await supabase
                        .from('user_company_access')
                        .select('company_id')
                        .eq('user_id', userId)
                        .eq('status', 'active')
                        .maybeSingle();
                    if (uca?.company_id) resolvedCompId = uca.company_id;
                }
                if (resolvedCompId) {
                    setCurrentCompanyId(prev => {
                        if (!prev) {
                            localStorage.setItem('app.current_company', resolvedCompId);
                            return resolvedCompId;
                        }
                        return prev;
                    });
                }

                if (profileError || !profile) {
                    console.warn('Could not fetch profile, defaulting to Employee role:', profileError?.message);
                    setUserRole('Employee');
                    setPermissions(['essp.view']);
                    return;
                }
                roleName = profile?.role || 'Employee';
            }

            setUserRole(roleName);

            // Explicit Admin or Super Admin bypass
            if (['admin', 'super admin', 'managing director', 'ceo'].includes(roleName?.toLowerCase() || '')) {
                setPermissions(['*']);
                return;
            }

            // Fetch permissions assigned to this role
            let rolePerms: string[] = [];

            let accessQuery = supabase
                .from('user_company_access')
                .select('role_id, roles(id, name, permissions)')
                .eq('user_id', userId)
                .eq('status', 'active');
            if (resolvedCompId) {
                accessQuery = accessQuery.eq('company_id', resolvedCompId);
            }
            const { data: userAccess } = await accessQuery.limit(1).maybeSingle();

            if ((userAccess as any)?.roles?.permissions && Array.isArray((userAccess as any).roles.permissions)) {
                rolePerms = (userAccess as any).roles.permissions;
            } else {
                // 2. Fallback: Lookup role by name in roles table (company-scoped first)
                let roleQuery = supabase
                    .from('roles')
                    .select('permissions')
                    .ilike('name', roleName);
                if (resolvedCompId) {
                    roleQuery = roleQuery.eq('company_id', resolvedCompId);
                }
                let { data: roleData } = await roleQuery.limit(1).maybeSingle();

                if (!roleData && resolvedCompId) {
                    const { data: fallbackRoleData } = await supabase
                        .from('roles')
                        .select('permissions')
                        .ilike('name', roleName)
                        .limit(1)
                        .maybeSingle();
                    roleData = fallbackRoleData;
                }

                if (roleData?.permissions && Array.isArray(roleData.permissions)) {
                    rolePerms = roleData.permissions;
                }
            }

            // Fetch per-user permission overrides (additive grants only).
            // NOTE: Organisation's Edit User modal writes granted=false for all unchecked checkboxes,
            // so granted=false rows must NEVER subtract permissions granted by the user's Role.
            // View-only / no-edit / no-delete restrictions are stored as granted=true for 'data.view_only', 'data.no_edit', 'data.no_delete'.
            let userPermQuery = supabase
                .from('user_permissions')
                .select('permission')
                .eq('user_id', userId)
                .eq('granted', true);
            if (resolvedCompId) {
                userPermQuery = userPermQuery.or(`company_id.eq.${resolvedCompId},company_id.is.null`);
            }
            const { data: userPerms } = await userPermQuery;

            const extraPerms = (userPerms || []).map((p: any) => p.permission);
            const merged = Array.from(new Set([...rolePerms, ...extraPerms]));

            // Set exact permissions assigned to the role (do NOT default to ['*'])
            setPermissions(merged);
        } catch (err) {
            console.error('Permission fetch crashed, setting Employee defaults:', err);
            setUserRole('Employee');
            setPermissions(['essp.view']);
        }
    };

    useEffect(() => {
        let isMounted = true;
        let fetchedUserId: string | null = null;
        let inFlightUserId: string | null = null;
        let inFlightPromise: Promise<void> | null = null;

        const syncUserRoleAndPermissions = async (userId: string) => {
            if (fetchedUserId === userId) return;
            if (inFlightUserId === userId && inFlightPromise) {
                return inFlightPromise;
            }
            inFlightUserId = userId;
            const promise = Promise.resolve(fetchUserRoleAndPermissions(userId))
                .then(() => {
                    if (isMounted) {
                        fetchedUserId = userId;
                    }
                })
                .finally(() => {
                    if (inFlightUserId === userId) {
                        inFlightUserId = null;
                        inFlightPromise = null;
                    }
                });
            inFlightPromise = promise;
            return promise;
        };

        // Init Session
        supabase.auth.getSession().then(async ({ data: { session } }) => {
            if (!isMounted) return;
            setSession(session);
            setUser(session?.user ?? null);

            // Restore company from local storage if valid
            const storedCompany = localStorage.getItem('app.current_company');
            if (storedCompany) setCurrentCompanyId(storedCompany);

            // Fetch user role from profile
            if (session?.user) {
                await syncUserRoleAndPermissions(session.user.id);
            }

            if (isMounted) setLoading(false);
        });

        // Listen for changes
        const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
            if (!isMounted) return;
            setSession(session);
            setUser(session?.user ?? null);
            setLoading(false);

            if (!session || event === 'SIGNED_OUT') {
                fetchedUserId = null;
                inFlightUserId = null;
                inFlightPromise = null;
                localStorage.removeItem('app.current_company');
                setCurrentCompanyId(null);
                setUserRole(null);
                setUserEmployeeId(null);
                setPermissions([]);
            } else if (event === 'TOKEN_REFRESHED' && fetchedUserId === session.user.id) {
                return;
            } else {
                if (event === 'USER_UPDATED') {
                    fetchedUserId = null;
                }
                syncUserRoleAndPermissions(session.user.id);
            }
        });

        return () => {
            isMounted = false;
            subscription.unsubscribe();
        };
    }, []);

    // ===== Session Timeout (15 min inactivity) =====
    const TIMEOUT_MS = 15 * 60 * 1000; // 15 minutes
    const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const resetTimer = useCallback(() => {
        if (timeoutRef.current) clearTimeout(timeoutRef.current);
        if (session) {
            timeoutRef.current = setTimeout(() => {
                alert('Your session has expired due to inactivity. Please log in again.');
                signOut();
            }, TIMEOUT_MS);
        }
    }, [session]);

    useEffect(() => {
        if (!session) {
            if (timeoutRef.current) clearTimeout(timeoutRef.current);
            return;
        }
        const events = ['mousemove', 'keydown', 'scroll', 'touchstart', 'click'];
        events.forEach(evt => window.addEventListener(evt, resetTimer));
        resetTimer(); // Start the timer
        return () => {
            events.forEach(evt => window.removeEventListener(evt, resetTimer));
            if (timeoutRef.current) clearTimeout(timeoutRef.current);
        };
    }, [session, resetTimer]);

    const selectCompany = async (companyId: string) => {
        setCurrentCompanyId(companyId);
        localStorage.setItem('app.current_company', companyId);

        // Update Supabase Global Headers (Optimization for RLS)
        // @ts-ignore
        if (supabase.rest) supabase.rest.headers['x-company-id'] = companyId;

        if (user) {
            // Re-fetch permissions for selected company
            fetchUserRoleAndPermissions(user.id);

            // Update Profile via secure RPC (with backward-compatible fallback)
            (supabase as any).rpc('rpc_switch_active_company', { p_company_id: companyId }).then(({ error: rpcErr }: any) => {
                if (rpcErr) {
                    // Fallback to direct update if RPC is not yet deployed
                    supabase.from('profiles').update({ company_id: companyId }).eq('id', user.id).then(({ error }) => {
                        if (error) console.error('Profile company_id update error:', error);
                    });
                }
            });
            supabase.from('activity_logs' as any).insert({
                company_id: companyId,
                user_id: user.id,
                user_email: user.email,
                action: 'LOGIN',
                description: `User session activated: ${user.email}`
            }).then(({ error }: any) => {
                if (error) console.error('Activity log login error:', error);
            });
        }
    };

    const signOut = async () => {
        // Log LOGOUT activity before clearing credentials and session
        try {
            if (user && currentCompanyId) {
                await supabase.from('activity_logs' as any).insert({
                    company_id: currentCompanyId,
                    user_id: user.id,
                    user_email: user.email,
                    action: 'LOGOUT',
                    description: `User session ended: ${user.email}`
                });
            }
        } catch (err) {
            console.error('Failed to log logout activity:', err);
        }

        localStorage.removeItem('app.current_company');
        setCurrentCompanyId(null);
        setUserRole(null);
        setUserEmployeeId(null);
        setPermissions([]);
        // Clear header
        // @ts-ignore
        delete supabase.rest.headers['x-company-id'];

        await supabase.auth.signOut();
    };

    // Restore header on init
    useEffect(() => {
        if (currentCompanyId) {
            // @ts-ignore
            supabase.rest.headers['x-company-id'] = currentCompanyId;
        }
    }, [currentCompanyId]);

    const hasPermission = (permission: string) => {
        if (permissions.includes('*')) return true; // Super admin wildcard
        if (['admin', 'super admin', 'managing director', 'ceo'].includes(userRole?.toLowerCase() || '')) return true; // Admin & Executive bypass
        if (permissions.includes(permission)) return true;
        // If checking for a .view permission, having .manage grants view capability
        if (permission.endsWith('.view') && permissions.includes(permission.replace('.view', '.manage'))) {
            return true;
        }
        return false;
    };

    // Default safety: All existing users keep full edit and delete permissions.
    // Restricted only when explicitly designated as view-only or restricted.
    const isViewOnly = permissions.includes('data.view_only');
    const canEdit = !isViewOnly && (permissions.includes('*') || permissions.includes('data.edit') || !permissions.some(p => p === 'data.no_edit'));
    const canDelete = !isViewOnly && (permissions.includes('*') || permissions.includes('data.delete') || !permissions.some(p => p === 'data.no_delete'));

    return (
        <AuthContext.Provider value={{ session, user, loading, signOut, currentCompanyId, selectCompany, userRole, userEmployeeId, permissions, hasPermission, isViewOnly, canEdit, canDelete }}>
            {children}
        </AuthContext.Provider>
    );
};

export const useAuth = () => {
    const context = useContext(AuthContext);
    if (!context) {
        throw new Error('useAuth must be used within an AuthProvider');
    }
    return context;
};
