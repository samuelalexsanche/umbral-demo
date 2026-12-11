-- Verificación en dos pasos (TOTP) para administradores.
-- Si un usuario tiene un factor verificado, sus permisos de administrador solo valen
-- cuando la sesión pasó el segundo paso (aal2). Con solo la contraseña (aal1) se comporta
-- como un usuario sin privilegios: una contraseña robada ya no basta.
create or replace function needs_mfa() returns boolean language sql stable security definer set search_path = public, auth as $$
  select exists (select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status = 'verified')
     and coalesce(auth.jwt() ->> 'aal', 'aal1') <> 'aal2'
$$;

create or replace function is_admin() returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(me_role() = 'superadmin', false) and not needs_mfa()
$$;

revoke all on function needs_mfa() from public;
grant execute on function needs_mfa() to authenticated, anon;
