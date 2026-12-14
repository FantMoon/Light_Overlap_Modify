// 선택 기능: Supabase 소셜 로그인으로 '나의 색'을 계정에 저장 → 재방문 시 같은 색.
// 서버에 SUPABASE_URL / SUPABASE_ANON_KEY가 없으면 아무것도 하지 않는다.
// 테이블 스키마는 docs/개발계획서.md '저장소' 절 참고.
let client = null;

export async function initAccount(cfg) {
  if (!cfg?.supabase) return null;
  try {
    const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm');
    client = createClient(cfg.supabase.url, cfg.supabase.anonKey);
    return client;
  } catch (e) {
    console.warn('Supabase 로드 실패', e);
    return null;
  }
}

export const accountEnabled = () => !!client;

export async function currentUser() {
  if (!client) return null;
  const { data } = await client.auth.getUser();
  return data?.user ?? null;
}

export async function signIn(provider = 'kakao') {
  await client?.auth.signInWithOAuth({ provider, options: { redirectTo: location.origin + '/' } });
}

export async function signOut() {
  await client?.auth.signOut();
}

export async function loadColor() {
  const user = await currentUser();
  if (!user) return null;
  const { data } = await client.from('participant_colors').select('hue, family').eq('user_id', user.id).maybeSingle();
  return data ? { hue: data.hue, family: data.family, source: 'account' } : null;
}

export async function saveColor({ hue, family }) {
  const user = await currentUser();
  if (!user) return false;
  // 한 번 정해진 색은 바뀌지 않는다: 이미 있으면 덮어쓰지 않음
  const { error } = await client.from('participant_colors').insert({ user_id: user.id, hue, family });
  return !error || error.code === '23505';
}
