<?php
// api/v1_runtime.php
declare(strict_types=1);

// Private runtime (output-over-time) curves, authenticated by the person's API token.
//
//   GET    /api/v1/runtime                      -> {"items":[{"id","label","group","unit","intervalSeconds","points","updatedAt"}], "total":N}
//   GET    /api/v1/runtime?full=1               -> same list, each item also carrying "values"
//   GET    /api/v1/runtime?id=<id>              -> {"id","label","group","unit","intervalSeconds","points","values":[...]}
//   POST   /api/v1/runtime  {"items":[{"label","group","unit","intervalSeconds","values":[...]}]}   -> {"saved":N,"skipped":[...]}
//   POST   /api/v1/runtime  (Content-Type: text/csv, or multipart field "file")                      -> {"saved":N,"skipped":[...]}
//          CSV: first column = minutes, every other column = one light (header = its label).
//          Optional info rows under the header, first cell "#group", "#unit", "#cct", "#duv", "#cri", "#r9", "#r12", "#rf", "#rg", "#tempF".
//          Optional query: ?group=<name>&unit=<lumens>&interval=<seconds between readings>&name=<label prefix>
//          interval: use it when the first column is just a row number (a TKLamp Output*.csv); the readings are that many seconds apart.
//   POST   /api/v1/runtime?duration=<id>&minutes=<n>  -> {"intervalSeconds":s}  (fixes the spacing of a curve so it lasts n minutes)
//          Optional per item: "temps":[{"ch":0,"name":"Temp 1","values":[...]}] (up to 4 sensors, one value per sample, null for none); returned by ?id= and ?full=1.
//          Optional per item: "meta":{"cct","duv","cri","r9","r12","rf","rg","tempF"}. An item with only label + meta updates the readings of an existing curve.
//   POST   /api/v1/runtime?share=<id>           -> {"shareToken":"..."}  (makes or reuses the curve's share link token)
//   POST   /api/v1/runtime?unshare=<id>         -> {"shareToken":null}   (stops sharing; old links stop working)
//   POST   /api/v1/runtime?trim=<id>            -> {"trimmed":N,"points":M}  (drops the near-dark readings before the light came on)
//   POST   /api/v1/runtime?light=<id>   {"lightId":12 | null}   -> {"id","lightId","lightName"}   (attach a curve to one of the owner's lights, or detach it)
//   POST   /api/v1/runtime?note=<id>    {"notes":"..."}   -> {"id","notes"}   (edit a curve's note; empty clears it; an upload may also carry "notes")
//   POST   /api/v1/runtime?rename=<id>  {"label":"New name"}   -> {"id":"<new id>","label":...}   (rename a curve; its share link keeps working)
//   DELETE /api/v1/runtime?id=<id>              -> {"deleted":1}   (or POST ?delete=<id>)
//
// The same endpoint is also served at /api/runtime for the website (session sign-in instead of an API token).
// Admins: add ?for_user=<id> to any call to act on that user's curves.
// Curves are stored per user and are private to the token's owner. Re-sending a label replaces that curve.

require_once __DIR__ . '/_core/response.php';
require_once __DIR__ . '/_core/db.php';
require_once __DIR__ . '/_core/api_token.php';
require_once __DIR__ . '/_core/ratelimit.php';
require_once __DIR__ . '/_core/runtime_curves.php';
require_once __DIR__ . '/_core/auth.php';

cors_headers();
header('Cache-Control: no-store');

$db   = get_db();
$user = user_from_api_token($db, api_token_from_request());
if (!$user) $user = require_auth(); // the website sends its session token instead of an API token
$uid = (int)$user['id'];

// Admins: GET ?users=1 lists the users who have any curves ({"users":[{"id":..,"count":..}]}), for the website's user picker.
if ($_SERVER['REQUEST_METHOD'] === 'GET' && isset($_GET['users'])) {
    $a = $db->prepare('SELECT is_admin FROM users WHERE id = ?');
    $a->execute([$uid]);
    if ((int)$a->fetchColumn() !== 1) json_error('Admins only', 403);
    runtime_curves_ensure($db);
    $q = $db->prepare('SELECT user_id, COUNT(*) AS n FROM runtime_curves WHERE user_id <> ? GROUP BY user_id'); // not the admin's own ("My own curves" covers those)
    $q->execute([$uid]);
    $rows = $q->fetchAll();
    json_out(['users' => array_map(fn($r) => ['id' => (int)$r['user_id'], 'count' => (int)$r['n']], $rows)]);
}

// Admins can work on another user's curves: add ?for_user=<user id> (or a "for_user" form field).
$actorId = $uid;   // who is signed in (a rename of someone else's curve needs the super-admin role)
$forUser = (int)($_GET['for_user'] ?? $_POST['for_user'] ?? 0);
if ($forUser > 0 && $forUser !== $uid) {
    $a = $db->prepare('SELECT is_admin FROM users WHERE id = ?');
    $a->execute([$uid]);
    if ((int)$a->fetchColumn() !== 1) json_error('Admins only', 403);
    $t = $db->prepare('SELECT 1 FROM users WHERE id = ?');
    $t->execute([$forUser]);
    if (!$t->fetchColumn()) json_error('No such user', 404);
    $uid = $forUser;
}

runtime_curves_ensure($db);

if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    if (isset($_GET['id'])) {
        $id = $_GET['id'];
        if (!runtime_curve_valid_id($id)) json_error('Bad id', 400);
        $s = $db->prepare('SELECT curve_id, label, group_name, unit, interval_s, points, payload, meta, temps, share_token, notes, light_id, (SELECT name FROM lights WHERE lights.id = runtime_curves.light_id AND lights.user_id = runtime_curves.user_id) AS light_name FROM runtime_curves WHERE user_id = ? AND curve_id = ?');
        $s->execute([$uid, $id]);
        $r = $s->fetch();
        if (!$r) json_error('Not found', 404);
        $vals = json_decode((string)$r['payload'], true);
        json_out(['id' => $r['curve_id'], 'label' => $r['label'], 'group' => $r['group_name'], 'unit' => $r['unit'],
                  'intervalSeconds' => (float)$r['interval_s'], 'points' => (int)$r['points'], 'meta' => json_decode((string)$r['meta'], true) ?: new stdClass(), 'shareToken' => $r['share_token'] ?? null, 'notes' => (string)($r['notes'] ?? ''), 'lightId' => $r['light_id'] !== null && $r['light_name'] !== null ? (int)$r['light_id'] : null, 'lightName' => $r['light_name'],
                  'temps' => json_decode((string)($r['temps'] ?? ''), true) ?: [], 'values' => is_array($vals) ? $vals : []]);
    }
    $full = !empty($_GET['full']); // ?full=1 also returns every curve's values (the website uses this)
    $s = $db->prepare('SELECT curve_id, label, group_name, unit, interval_s, points, meta, share_token, notes, light_id, (SELECT name FROM lights WHERE lights.id = runtime_curves.light_id AND lights.user_id = runtime_curves.user_id) AS light_name, updated_at, (temps IS NOT NULL) AS has_temps' . ($full ? ', payload, temps' : '') . ' FROM runtime_curves WHERE user_id = ? ORDER BY group_name, label');
    $s->execute([$uid]);
    $items = [];
    foreach ($s->fetchAll() as $r) {
        $row = ['id' => $r['curve_id'], 'label' => $r['label'], 'group' => $r['group_name'], 'unit' => $r['unit'],
                'intervalSeconds' => (float)$r['interval_s'], 'points' => (int)$r['points'], 'meta' => json_decode((string)$r['meta'], true) ?: new stdClass(), 'shareToken' => $r['share_token'] ?? null, 'notes' => (string)($r['notes'] ?? ''), 'lightId' => $r['light_id'] !== null && $r['light_name'] !== null ? (int)$r['light_id'] : null, 'lightName' => $r['light_name'], 'updatedAt' => $r['updated_at'], 'hasTemps' => (bool)$r['has_temps']];
        if ($full) {
            $v = json_decode((string)$r['payload'], true);
            [$dv, $di] = runtime_downsample(is_array($v) ? $v : [], (float)$r['interval_s']);
            $row['values'] = $dv;
            $row['temps'] = runtime_downsample_temps(json_decode((string)($r['temps'] ?? ''), true) ?: [], is_array($v) ? count($v) : 0);
            if ($di !== (float)$r['interval_s']) { $row['intervalSeconds'] = $di; $row['downsampled'] = true; $row['sourceIntervalSeconds'] = (float)$r['interval_s']; }
        }
        $items[] = $row;
    }
    json_out(['items' => $items, 'total' => count($items)]);
}

if ($_SERVER['REQUEST_METHOD'] === 'DELETE') {
    $id = $_GET['id'] ?? null;
    if (!runtime_curve_valid_id($id)) json_error('Send ?id=<curve id>', 400);
    $d = $db->prepare('DELETE FROM runtime_curves WHERE user_id = ? AND curve_id = ?');
    $d->execute([$uid, $id]);
    json_out(['deleted' => $d->rowCount()]);
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') json_error('Method not allowed', 405);

if (isset($_GET['delete'])) {   // same as DELETE ?id=, for clients and hosts that only allow GET and POST
    $did = $_GET['delete'];
    if (!runtime_curve_valid_id($did)) json_error('Bad id', 400);
    $d = $db->prepare('DELETE FROM runtime_curves WHERE user_id = ? AND curve_id = ?');
    $d->execute([$uid, $did]);
    json_out(['deleted' => $d->rowCount()]);
}

// The owner can change their own curves' name and note; changing another user's takes the super-admin role.
function runtime_require_owner_or_super(PDO $db, int $uid, int $actorId): void {
    if ($uid === $actorId) return;
    $sa = $db->prepare('SELECT is_super_admin FROM users WHERE id = ?');
    $sa->execute([$actorId]);
    if ((int)$sa->fetchColumn() !== 1) json_error('Only a super admin can change another user\'s runtime', 403);
}

if (isset($_GET['note'])) {
    $nid = $_GET['note'];
    if (!runtime_curve_valid_id($nid)) json_error('Bad id', 400);
    runtime_require_owner_or_super($db, $uid, $actorId);
    $nb = body();
    $notes = mb_substr(trim((string)($nb['notes'] ?? '')), 0, 2000, 'UTF-8');
    $u = $db->prepare('UPDATE runtime_curves SET notes = ? WHERE user_id = ? AND curve_id = ?');
    $u->execute([$notes === '' ? null : $notes, $uid, $nid]);
    $e = $db->prepare('SELECT 1 FROM runtime_curves WHERE user_id = ? AND curve_id = ?');
    $e->execute([$uid, $nid]);
    if (!$e->fetchColumn()) json_error('Not found', 404);
    json_out(['id' => $nid, 'notes' => $notes]);
}

if (isset($_GET['light'])) {
    // Attach a run to one of its owner's lights (or detach it with {"lightId":null}), like a flicker reading attached to a report.
    $cid = $_GET['light'];
    if (!runtime_curve_valid_id($cid)) json_error('Bad id', 400);
    runtime_require_owner_or_super($db, $uid, $actorId);
    $lb = body();
    $lightId = isset($lb['lightId']) && $lb['lightId'] !== '' && $lb['lightId'] !== null ? (int)$lb['lightId'] : null;
    $e = $db->prepare('SELECT 1 FROM runtime_curves WHERE user_id = ? AND curve_id = ?');
    $e->execute([$uid, $cid]);
    if (!$e->fetchColumn()) json_error('Not found', 404);
    $lname = null;
    if ($lightId !== null) {
        $l = $db->prepare('SELECT name FROM lights WHERE id = ? AND user_id = ?');
        $l->execute([$lightId, $uid]);
        $lname = $l->fetchColumn();
        if ($lname === false) json_error('No such light', 404);
    }
    $db->prepare('UPDATE runtime_curves SET light_id = ? WHERE user_id = ? AND curve_id = ?')->execute([$lightId, $uid, $cid]);
    json_out(['id' => $cid, 'lightId' => $lightId, 'lightName' => $lname]);
}

if (isset($_GET['rename'])) {
    $rid = $_GET['rename'];
    if (!runtime_curve_valid_id($rid)) json_error('Bad id', 400);
    runtime_require_owner_or_super($db, $uid, $actorId);
    $rb = body();
    $label = trim((string)($rb['label'] ?? ($_GET['label'] ?? '')));
    if ($label === '') json_error('Send the new name as {"label":"..."}', 400);
    if (mb_strlen($label, 'UTF-8') > 160) $label = mb_substr($label, 0, 160, 'UTF-8');
    $cur = $db->prepare('SELECT label FROM runtime_curves WHERE user_id = ? AND curve_id = ?');
    $cur->execute([$uid, $rid]);
    if ($cur->fetchColumn() === false) json_error('Not found', 404);
    // A curve's id comes from its name (re-sending a name replaces the curve), so the id changes with the name.
    $newId = runtime_curve_id($label);
    if ($newId !== $rid) {
        $clash = $db->prepare('SELECT 1 FROM runtime_curves WHERE user_id = ? AND curve_id = ?');
        $clash->execute([$uid, $newId]);
        if ($clash->fetchColumn()) json_error('A curve with that name already exists', 409);
    }
    $db->prepare('UPDATE runtime_curves SET label = ?, curve_id = ? WHERE user_id = ? AND curve_id = ?')->execute([$label, $newId, $uid, $rid]);
    json_out(['id' => $newId, 'label' => $label]);
}

if (isset($_GET['duration'])) {
    $did = $_GET['duration'];
    $mins = (float)($_GET['minutes'] ?? 0);
    if (!runtime_curve_valid_id($did)) json_error('Bad id', 400);
    $q = $db->prepare('SELECT points FROM runtime_curves WHERE user_id = ? AND curve_id = ?');
    $q->execute([$uid, $did]);
    $pts = $q->fetchColumn();
    if ($pts === false) json_error('Not found', 404);
    $iv = $mins > 0 && (int)$pts > 1 ? $mins * 60.0 / ((int)$pts - 1) : 0.0;
    if ($iv < 0.01 || $iv > 3600) json_error('That length does not fit this curve (readings must be 0.01 s to 1 hour apart)', 400);
    $db->prepare('UPDATE runtime_curves SET interval_s = ? WHERE user_id = ? AND curve_id = ?')->execute([$iv, $uid, $did]);
    json_out(['intervalSeconds' => $iv, 'minutes' => $mins]);
}

if (isset($_GET['trim'])) {
    $tid = $_GET['trim'];
    if (!runtime_curve_valid_id($tid)) json_error('Bad id', 400);
    $q = $db->prepare('SELECT interval_s, payload, temps FROM runtime_curves WHERE user_id = ? AND curve_id = ?');
    $q->execute([$uid, $tid]);
    $row = $q->fetch();
    if (!$row) json_error('Not found', 404);
    $vals = json_decode((string)$row['payload'], true);
    if (!is_array($vals)) json_error('Curve has no values', 422);
    $new = runtime_trim_leading($vals, (float)$row['interval_s']);
    $n = count($vals) - count($new);
    if ($n > 0) {
        $tt = json_decode((string)($row['temps'] ?? ''), true) ?: [];
        foreach ($tt as &$t) $t['values'] = array_slice($t['values'], $n);   // the temperatures lose the same readings
        unset($t);
        $db->prepare('UPDATE runtime_curves SET payload = ?, points = ?, temps = ? WHERE user_id = ? AND curve_id = ?')->execute([json_encode($new), count($new), $tt ? json_encode($tt) : null, $uid, $tid]);
    }
    json_out(['trimmed' => $n, 'points' => count($new)]);
}

// Sharing: a curve stays private until its owner makes a link. Asking again returns the same token, so a link already handed
// out is never silently replaced; unshare clears it and the old link stops working.
foreach (['share', 'unshare'] as $act) {
    if (!isset($_GET[$act])) continue;
    $sid = $_GET[$act];
    if (!runtime_curve_valid_id($sid)) json_error('Bad id', 400);
    $cur = $db->prepare('SELECT share_token FROM runtime_curves WHERE user_id = ? AND curve_id = ?');
    $cur->execute([$uid, $sid]);
    $row = $cur->fetch();
    if (!$row) json_error('Not found', 404);
    if ($act === 'unshare') {
        $db->prepare('UPDATE runtime_curves SET share_token = NULL WHERE user_id = ? AND curve_id = ?')->execute([$uid, $sid]);
        json_out(['shareToken' => null]);
    }
    $tok = (string)($row['share_token'] ?? '');
    if ($tok === '') {
        $tok = runtime_new_share_token($db);
        $db->prepare('UPDATE runtime_curves SET share_token = ? WHERE user_id = ? AND curve_id = ?')->execute([$tok, $uid, $sid]);
    }
    json_out(['shareToken' => $tok]);
}

if (rl_count('runtime', (string)$uid, 60) > 30) json_error('Too many requests, try again in a minute', 429);
rl_hit('runtime', (string)$uid, 60);

// CSV (raw body or uploaded file) or JSON.
$type = strtolower((string)($_SERVER['CONTENT_TYPE'] ?? ''));
$items = null;
if (!empty($_FILES['file']['tmp_name']) && is_uploaded_file($_FILES['file']['tmp_name'])) {
    $parsed = runtime_curves_from_csv((string)file_get_contents($_FILES['file']['tmp_name']), trim((string)($_POST['group'] ?? $_GET['group'] ?? '')), trim((string)($_POST['unit'] ?? $_GET['unit'] ?? '')), (float)($_POST['interval'] ?? $_GET['interval'] ?? 0), trim((string)($_POST['name'] ?? $_GET['name'] ?? '')));
    if ($parsed['error']) json_error($parsed['error'], 400);
    $items = $parsed['items'];
} elseif (str_contains($type, 'text/csv') || str_contains($type, 'text/plain')) {
    $parsed = runtime_curves_from_csv((string)file_get_contents('php://input'), trim((string)($_GET['group'] ?? '')), trim((string)($_GET['unit'] ?? '')), (float)($_GET['interval'] ?? 0), trim((string)($_GET['name'] ?? '')));
    if ($parsed['error']) json_error($parsed['error'], 400);
    $items = $parsed['items'];
} else {
    $b = body();
    if (isset($b['items']) && is_array($b['items'])) $items = $b['items'];
}
if ($items === null) json_error('Send {"items":[...]}, a text/csv body, or a multipart "file"', 400);
if (count($items) > RUNTIME_MAX_PER_BATCH) json_error('Too many curves in one request (max ' . RUNTIME_MAX_PER_BATCH . ')', 413);

$count = $db->prepare('SELECT COUNT(*) FROM runtime_curves WHERE user_id = ?');
$count->execute([$uid]);
$have = (int)$count->fetchColumn();

$exists = $db->prepare('SELECT 1 FROM runtime_curves WHERE user_id = ? AND curve_id = ?');
$ins = $db->prepare(
    'INSERT INTO runtime_curves (user_id, curve_id, label, group_name, unit, interval_s, points, payload, meta, temps, notes) VALUES (?,?,?,?,?,?,?,?,?,?,?)
     ON DUPLICATE KEY UPDATE label = VALUES(label), group_name = VALUES(group_name), unit = VALUES(unit),
                             interval_s = VALUES(interval_s), points = VALUES(points), payload = VALUES(payload),
                             meta = COALESCE(VALUES(meta), meta), temps = VALUES(temps), notes = COALESCE(VALUES(notes), notes)'
);
$setMeta = $db->prepare('UPDATE runtime_curves SET meta = ? WHERE user_id = ? AND curve_id = ?');

$saved = 0;
$skipped = [];
foreach ($items as $it) {
    $label = is_array($it) ? trim((string)($it['label'] ?? '')) : '';
    // {"label":..., "meta":{...}} with no values: attach meter readings to a curve that already exists.
    if (is_array($it) && !isset($it['values']) && isset($it['meta'])) {
        $mid = runtime_curve_id($label);
        $exists->execute([$uid, $mid]);
        if ($label === '' || !$exists->fetchColumn()) { $skipped[] = ['label' => $label, 'reason' => 'no such curve to attach readings to']; continue; }
        $mm = runtime_meta_clean($it['meta']);
        $setMeta->execute([$mm ? json_encode($mm) : null, $uid, $mid]);
        $saved++;
        continue;
    }
    $c = runtime_curve_normalize($it);
    if (is_string($c)) { $skipped[] = ['label' => $label, 'reason' => $c]; continue; }
    $id = runtime_curve_id($c['label']);
    $exists->execute([$uid, $id]);
    $isNew = !$exists->fetchColumn();
    if ($isNew && $have >= RUNTIME_MAX_PER_USER) { $skipped[] = ['label' => $c['label'], 'reason' => 'curve limit reached (' . RUNTIME_MAX_PER_USER . ')']; continue; }
    // Account-wide ceiling on stored samples (counting this curve's replacement, not its old copy).
    $tot = $db->prepare('SELECT COALESCE(SUM(points), 0) FROM runtime_curves WHERE user_id = ? AND curve_id <> ?');
    $tot->execute([$uid, $id]);
    if ((int)$tot->fetchColumn() + count($c['values']) > RUNTIME_MAX_TOTAL_POINTS) { $skipped[] = ['label' => $c['label'], 'reason' => 'account storage limit reached (' . number_format(RUNTIME_MAX_TOTAL_POINTS) . ' points in total); delete some curves first']; continue; }
    $json = json_encode($c['values']);
    if ($json === false) { $skipped[] = ['label' => $c['label'], 'reason' => 'values could not be stored']; continue; }
    $ins->execute([$uid, $id, $c['label'], $c['group'], $c['unit'], $c['interval'], count($c['values']), $json, $c['meta'] ? json_encode($c['meta']) : null, $c['temps'] ? json_encode($c['temps']) : null, $c['notes'] ?? null]);
    $saved++;
    if ($isNew) $have++;
}
json_out(['saved' => $saved, 'skipped' => $skipped]);
