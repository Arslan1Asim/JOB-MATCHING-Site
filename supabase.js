/* =====================================================================
   SUPABASE CONNECTION  -  paste your own values here
   Dashboard > Project Settings > API  (use the anon / publishable key,
   never the service_role key in a browser page)
   ===================================================================== */
const SUPABASE_URL = window.APP_CONFIG?.SUPABASE_URL || 'https://pulzntjdspvyfxlulexp.supabase.co';
const SUPABASE_ANON_KEY = window.APP_CONFIG?.SUPABASE_ANON_KEY || 'sb_publishable_YrGR8V0SGtygJswm0RKkkg_COOfSO8X';

window.DB = (function () {
    const configured = !!SUPABASE_URL && !!SUPABASE_ANON_KEY && !SUPABASE_URL.includes('YOUR-PROJECT') && !SUPABASE_ANON_KEY.includes('YOUR-ANON');
    let sb = null, uid = null, candId = null, candReady = null, last = null, timer = null;
    const roles = new Map();   // role_title (lower) -> role_id

    // small status pill, bottom-left
    const pill = document.createElement('div');
    pill.style.cssText = 'position:fixed;left:14px;bottom:14px;z-index:2000;padding:6px 12px;border-radius:20px;font:600 12px var(--font);background:#1e293b;border:1px solid #475569;color:#cbd5e1;max-width:70vw';
    pill.style.cursor = 'pointer'; pill.title = 'Click to dismiss';
    pill.addEventListener('click', () => { pill.style.display = 'none'; });
    document.body.appendChild(pill);
    function status(msg, kind) {
        pill.style.display = 'block';
        pill.textContent = '🗄 ' + msg;
        pill.style.borderColor = kind === 'ok' ? '#10b981' : kind === 'err' ? '#ef4444' : '#f59e0b';
        pill.style.color = kind === 'ok' ? '#a7f3d0' : kind === 'err' ? '#fca5a5' : '#fcd34d';
    }
    const fail = (where, error) => { console.error('[Supabase] ' + where, error); status(where + ': ' + (error.message || error), 'err'); return null; };

    async function init() {
        if (!configured) return status('Supabase not configured (edit SUPABASE_URL / KEY). Using local storage only.', 'warn');
        if (!window.supabase) return status('supabase-js failed to load', 'err');
        sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
        let { data: { session } } = await sb.auth.getSession();
        if (!session) {
            const { data, error } = await sb.auth.signInAnonymously();
            if (error) {
                sb = null;
                const net = /failed to fetch|network|load failed/i.test(error.message || '');
                return fail(net ? 'Cannot reach Supabase (network, VPN, ad-blocker or firewall)' : 'Sign-in failed (check Auth > Anonymous sign-ins)', error);
            }
            session = data.session;
        }
        uid = session.user.id;
        const { data: rt, error } = await sb.from('role_template').select('role_id, role_title');
        if (error) { sb = null; return fail('Could not read role_template (did you run the SQL?)', error); }
        rt.forEach(r => roles.set(r.role_title.toLowerCase(), r.role_id));
        status('Supabase connected (' + roles.size + ' role templates)', 'ok');
    }

    async function replaceRows(table, rows) {
        const del = await sb.from(table).delete().eq('candidate_id', candId);
        if (del.error) throw del.error;
        if (rows.length) { const ins = await sb.from(table).insert(rows); if (ins.error) throw ins.error; }
    }

    // Save the parsed resume as a candidate with all child rows
    function saveCandidate(c, text, file, location) {
        if (!sb) return;
        candReady = (async () => {
            try {
                const row = { user_id: uid, full_name: (c.name || 'Candidate').slice(0, 100), email: c.email ? c.email.slice(0, 150) : null,
                    phone: c.phone ? c.phone.slice(0, 30) : null, preferred_location: location ? location.slice(0, 100) : null,
                    total_experience: Math.min(999.9, c.experience_years || 0) };
                const r = await sb.from('candidate').upsert(row, { onConflict: 'user_id,email' }).select('candidate_id').single();
                if (r.error) throw r.error;
                candId = r.data.candidate_id;

                const f = file || { name: 'pasted-text', type: 'txt' };
                let x = await sb.from('resume').insert({ candidate_id: candId, file_name: f.name.slice(0, 255), file_type: f.type, extracted_text: text });
                if (x.error) throw x.error;

                await replaceRows('education', (c.education || []).slice(0, 6).map(e => ({ candidate_id: candId, degree: (e.degree || '').slice(0, 100), institution: (e.institution || '').slice(0, 150), graduation_year: e.year || null })));
                await replaceRows('work_experience', (c.titles || []).map(t => ({ candidate_id: candId, job_title: t.slice(0, 100) })));
                await replaceRows('certification', (c.approvals || []).map(a => ({ candidate_id: candId, certification_name: a.slice(0, 150) })));

                const names = [...new Set((c.skills || []).map(s => s.toLowerCase().trim().slice(0, 100)).filter(Boolean))];
                if (names.length) {
                    x = await sb.from('skill').upsert(names.map(n => ({ skill_name: n })), { onConflict: 'skill_name', ignoreDuplicates: true });
                    if (x.error) throw x.error;
                    const s = await sb.from('skill').select('skill_id, skill_name').in('skill_name', names);
                    if (s.error) throw s.error;
                    await replaceRows('candidate_skill', s.data.map(k => ({ candidate_id: candId, skill_id: k.skill_id })));
                } else await replaceRows('candidate_skill', []);

                status('Saved candidate #' + candId + ' to Supabase', 'ok');
            } catch (e) { candId = null; fail('Save candidate failed', e); }
        })();
        candReady.then(() => { if (last) flush(); });
    }

    // Called by the suggestion panel every time it re-renders (debounced)
    function onSuggestions(items, loc, years) {
        last = { items, loc, years };
        clearTimeout(timer); timer = setTimeout(flush, 1200);
    }

    async function flush() {
        if (!sb || !candReady || !last) return;
        await candReady; if (!candId) return;
        const { items, loc, years } = last; last = null;
        try {
            await sb.from('candidate').update({ preferred_location: loc || null, total_experience: Math.min(999.9, years || 0) }).eq('candidate_id', candId);
            const rows = items.filter(i => roles.has(i.title.toLowerCase())).map(i => ({
                candidate_id: candId, role_id: roles.get(i.title.toLowerCase()),
                skill_score: +i.skill.toFixed(2), experience_score: +i.exp.toFixed(2), education_score: +i.edu.toFixed(2), total_fit_score: +i.total.toFixed(2) }));
            if (!rows.length) return;
            const m = await sb.from('job_match').upsert(rows, { onConflict: 'candidate_id,role_id' }).select('match_id, role_id');
            if (m.error) throw m.error;
            const titleByRole = new Map(items.map(i => [roles.get(i.title.toLowerCase()), i.title]));
            const links = [];
            m.data.forEach(r => {
                const t = titleByRole.get(r.role_id), q = encodeURIComponent(t), l = encodeURIComponent(loc || '');
                [['LinkedIn', 'https://www.linkedin.com/jobs/search/?keywords=' + q + '&location=' + l],
                 ['Indeed', 'https://www.indeed.com/jobs?q=' + q + '&l=' + l],
                 ['NaukriGulf', 'https://www.naukrigulf.com/jobs-in-gulf?keyword=' + q],
                 ['Google Jobs', 'https://www.google.com/search?q=' + q + '+jobs' + (loc ? '+in+' + l : '') + '&ibp=htl;jobs']]
                 .forEach(([p, u]) => links.push({ match_id: r.match_id, platform_name: p, search_location: loc ? loc.slice(0, 100) : null, search_url: u }));
            });
            const ids = m.data.map(r => r.match_id);
            let d = await sb.from('search_link').delete().in('match_id', ids); if (d.error) throw d.error;
            d = await sb.from('search_link').insert(links); if (d.error) throw d.error;
            status('Saved ' + rows.length + ' matches + ' + links.length + ' search links', 'ok');
        } catch (e) { fail('Save matches failed', e); }
    }

    async function setStatus(job, newStatus) {
        if (!sb || !candReady) return;
        await candReady; const rid = roles.get((job.title || '').toLowerCase());
        if (!candId || !rid) return;
        const r = await sb.from('job_match').upsert({ candidate_id: candId, role_id: rid, application_status: newStatus }, { onConflict: 'candidate_id,role_id' });
        if (r.error) fail('Status save failed', r.error); else status('Status "' + newStatus + '" saved', 'ok');
    }

    async function saveLetter(title, content) {
        if (!sb || !candReady) return;
        await candReady; const rid = roles.get((title || '').toLowerCase());
        if (!candId || !rid) return;
        const r = await sb.from('cover_letter').upsert({ candidate_id: candId, role_id: rid, letter_content: content, generated_at: new Date().toISOString() }, { onConflict: 'candidate_id,role_id' });
        if (r.error) fail('Cover letter save failed', r.error); else status('Cover letter saved', 'ok');
    }

    function reset() { candId = null; candReady = null; last = null; }

    // hook into the existing buttons (these listeners run after the originals)
    document.getElementById('parseAndMatchBtn').addEventListener('click', () => {
        const text = document.getElementById('cvTextInput').value;
        if (!text || text.trim().length < 10) return;
        saveCandidate(currentProfile, text, window.__cvFile, document.getElementById('rsLoc').value.trim());
    });
    document.getElementById('resetProfileBtn').addEventListener('click', reset);
    document.getElementById('copyClBtn').addEventListener('click', () => {
        saveLetter(document.getElementById('clJobTitle').innerText, document.getElementById('clContent').value);
    });

    init().catch(e => fail('Init failed', e));
    return { onSuggestions, setStatus, saveLetter, saveCandidate, reset };
})();
