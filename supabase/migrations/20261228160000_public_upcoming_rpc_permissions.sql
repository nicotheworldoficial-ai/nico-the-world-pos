revoke all on function public.get_public_upcoming_items(text)
  from public, anon, authenticated;
grant execute on function public.get_public_upcoming_items(text)
  to anon, authenticated;

notify pgrst, 'reload schema';
