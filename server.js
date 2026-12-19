require('dotenv').config();
const express = require('express');
const m = require('mongoose');
const session = require('express-session');
const Store = require('connect-mongo');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const limit = require('express-rate-limit');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const L = require('./lib');
const { User, Video, Payment, Note } = L;
const E = process.env;
const MONGO_URI = E.MONGO_URL || E.MONGO_URI || E.MONGODB_URI;

if (!MONGO_URI) {
  console.error('Missing MONGO_URL (or MONGO_URI) environment variable');
  process.exit(1);
}

const app = express();
app.set('view engine', 'ejs');
app.set('trust proxy', 1);
app.use(express.static('public'));

app.post('/webhooks/dvary', express.raw({ type: 'application/json' }), async (req, res) => {
  const h = /^t=(\d+),v1=([a-f0-9]{64})$/.exec(req.get('X-Dvary-Signature') || '');
  if (!h || !E.DVARY_WEBHOOK_SECRET || Math.abs(Date.now() / 1000 - h[1]) > 300) return res.sendStatus(400);
  const x = crypto.createHmac('sha256', E.DVARY_WEBHOOK_SECRET).update(`${h[1]}.${req.body}`).digest('hex');
  if (!crypto.timingSafeEqual(Buffer.from(x), Buffer.from(h[2]))) return res.sendStatus(401);
  const p = await Payment.findOne({ pid: JSON.parse(req.body).data?.object?.id });
  if (p) await L.sync(p);
  res.sendStatus(200);
});

app.use(express.urlencoded({ extended: false }));

app.use(session({
  secret: E.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
  resave: false,
  saveUninitialized: false,
  store: Store.create({ mongoUrl: MONGO_URI }),
  cookie: { httpOnly: true, sameSite: 'lax', secure: 'auto', maxAge: 30 * 864e5 }
}));

app.use(async (req, res, next) => {
  req.user = req.session.uid ? await User.findById(req.session.uid) : null;
  Object.assign(res.locals, {
    user: req.user,
    site: E.SITE_NAME || 'Dvary Play',
    notes: await Note.find().sort('-createdAt').limit(15),
    msg: String(req.query.msg || '')
  });
  next();
});

const go = (res, to, msg) => res.redirect(to + (msg ? '?msg=' + encodeURIComponent(msg) : ''));
const auth = (req, res, next) => (req.user ? next() : go(res, '/login', 'Ingia kwanza'));
const admin = (req, res, next) => (['admin', 'super'].includes(req.user?.role) ? next() : res.sendStatus(403));
const boss = (req, res, next) => (req.user?.role === 'super' ? next() : res.sendStatus(403));
const find = async (Model, id) => (m.isValidObjectId(id) ? Model.findById(id) : null);
const paid = async (u, v) => !!u && (u.role !== 'user' || !!(await Payment.exists({ user: u._id, video: v._id, status: 'paid' })));

app.get('/', async (req, res) => {
  const type = req.query.type;
  const q = String(req.query.q || '').slice(0, 50);
  const f = {
    ...(type === 'free' && { vip: false }),
    ...(type === 'vip' && { vip: true }),
    ...(q && { title: new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') })
  };
  const videos = await Video.find(f).sort('-createdAt').limit(60);
  for (const v of videos) v.img = `/media/${v.id}/thumb`;
  res.render('home', { videos, type, q });
});

app.get('/video/:id', async (req, res) => {
  const v = await find(Video, req.params.id);
  if (!v) return res.sendStatus(404);
  const full = !v.vip || (await paid(req.user, v));
  res.render('watch', { v, full, src: `/media/${v.id}/${full ? 'full' : 'preview'}`, poster: `/media/${v.id}/thumb` });
});

app.get('/media/:id/:kind', async (req, res) => {
  const v = await find(Video, req.params.id);
  const k = req.params.kind;
  const name = v && { thumb: v.thumb, full: v.key, preview: v.preview }[k];
  if (!name) return res.sendStatus(404);
  if (k === 'full' && v.vip && !(await paid(req.user, v))) return res.sendStatus(403);
  if (/^https?:/.test(name)) return res.redirect(name);
  res.sendFile(name, { root: L.DIR });
});

app.post('/video/:id/pay', auth, limit({ windowMs: 6e5, limit: 6 }), async (req, res) => {
  const v = await find(Video, req.params.id);
  if (!v?.vip) return res.sendStatus(404);
  const back = '/video/' + v.id;
  const phone = String(req.body.phone || '').replace(/\D/g, '');
  if (await paid(req.user, v)) return go(res, back);
  if (!/^(0|255)[67]\d{8}$/.test(phone)) return go(res, back, 'Namba ya simu si sahihi');
  const old = await Payment.findOne({ user: req.user._id, video: v._id, status: 'processing', createdAt: { $gt: Date.now() - 3e5 } });
  if (old) return go(res, '/payment/' + old.id);
  const p = await Payment.create({ user: req.user._id, video: v._id, amount: v.price, phone });
  try {
    const d = await L.dvary('/payments/push', { amount: v.price, currency: 'TZS', order_id: p.id, description: v.title.slice(0, 200), customer: { name: req.user.name, phone } }, p.id);
    p.pid = d.id;
    await p.save();
    go(res, '/payment/' + p.id);
  } catch (e) {
    p.status = 'failed';
    p.note = e.message;
    await p.save();
    go(res, back, e.message);
  }
});

app.get('/payment/:id', auth, async (req, res) => {
  const p = await find(Payment, req.params.id);
  if (!p || !p.user.equals(req.user._id)) return res.sendStatus(404);
  await L.sync(p).catch(() => {});
  if (p.status === 'paid') return go(res, '/video/' + p.video, 'Malipo yamepokelewa, furahia!');
  if (p.status === 'failed') return go(res, '/video/' + p.video, 'Malipo hayakukamilika, jaribu tena');
  res.render('auth', { mode: 'wait' });
});

app.get(['/login', '/register'], (req, res) => res.render('auth', { mode: req.path.slice(1) }));
app.use(['/login', '/register'], limit({ windowMs: 9e5, limit: 20 }));

const signin = (req, res, u) => req.session.regenerate(() => {
  req.session.uid = u.id;
  res.redirect(u.role === 'user' ? '/' : '/admin');
});

app.post('/register', async (req, res) => {
  const { name, email, password } = req.body;
  if (!name || !/^\S+@\S+$/.test(email) || String(password).length < 6) return go(res, '/register', 'Jaza vizuri (nywila herufi 6+)');
  if (await User.exists({ email: email.toLowerCase().trim() })) return go(res, '/register', 'Email imeshatumika');
  signin(req, res, await User.create({ name, email, password: await bcrypt.hash(password, 10) }));
});

app.post('/login', async (req, res) => {
  const u = await User.findOne({ email: String(req.body.email).toLowerCase().trim() });
  if (!u || !(await bcrypt.compare(String(req.body.password), u.password))) return go(res, '/login', 'Email au nywila si sahihi');
  signin(req, res, u);
});

app.post('/logout', (req, res) => req.session.destroy(() => res.redirect('/')));

app.use('/admin', auth, admin);

app.get('/admin', async (req, res) => {
  const [videos, payments, admins, users, sum] = await Promise.all([
    Video.find().sort('-createdAt'),
    Payment.find().sort('-createdAt').limit(100).populate('user video'),
    User.find({ role: { $ne: 'user' } }),
    User.countDocuments(),
    Payment.aggregate([{ $match: { status: 'paid' } }, { $group: { _id: null, t: { $sum: '$amount' } } }])
  ]);
  res.render('admin', { videos, payments, admins, users, total: sum[0]?.t || 0 });
});

const up = multer({ dest: L.file('tmp'), limits: { fileSize: 2e9 } }).fields([
  { name: 'video', maxCount: 1 },
  { name: 'thumb', maxCount: 1 }
]);

app.post('/admin/videos', up, async (req, res) => {
  const v = req.files?.video?.[0];
  const t = req.files?.thumb?.[0];
  const tmp = [v?.path, t?.path];
  const made = [];
  try {
    const { title, description } = req.body;
    const vip = req.body.vip === '1';
    const price = vip ? Math.round(+req.body.price) : 0;
    const link = String(req.body.url || '').trim();
    const ext = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' }[t?.mimetype];
    if (!title || !ext || !(v || link)) throw new Error('Weka jina, picha, na faili la video au link');
    if (v && path.extname(v.originalname).toLowerCase() !== '.mp4') throw new Error('Video iwe MP4');
    if (!v && !/^https?:\/\//.test(link)) throw new Error('Link ianze na https://');
    if (vip && !(price >= 500)) throw new Error('Bei ya VIP ianzie TZS 500');
    const id = crypto.randomUUID();
    const src = v ? v.path : link;
    const sec = await L.duration(src);
    const previewSec = sec > 300 ? 300 : Math.floor(sec / 4);
    const d = { title, description, vip, price, previewSec, key: v ? id + '.mp4' : link, thumb: id + '-thumb' + ext };
    if (v) {
      made.push(d.key);
      await L.cut(src, L.file(d.key));
    }
    made.push(d.thumb);
    await fs.promises.copyFile(t.path, L.file(d.thumb));
    if (vip) {
      d.preview = id + '-preview.mp4';
      made.push(d.preview);
      await L.cut(src, L.file(d.preview), previewSec);
    }
    await Video.create(d);
    go(res, '/admin', 'Video imehifadhiwa');
  } catch (e) {
    await Promise.all(made.map(L.del));
    go(res, '/admin', e.message);
  } finally {
    tmp.forEach((f) => f && fs.rm(f, { force: true }, () => {}));
  }
});

app.post('/admin/videos/:id/price', async (req, res) => {
  const v = await find(Video, req.params.id);
  const price = Math.round(+req.body.price);
  if (!v?.vip || !(price >= 500)) return go(res, '/admin', 'Bei ianzie TZS 500');
  v.price = price;
  await v.save();
  go(res, '/admin', 'Bei imebadilishwa');
});

app.post('/admin/videos/:id/delete', async (req, res) => {
  const v = await find(Video, req.params.id);
  if (v) {
    await Promise.all([v.key, v.preview, v.thumb].map(L.del));
    await v.deleteOne();
  }
  go(res, '/admin', 'Imefutwa');
});

app.post('/admin/payments/:id/check', async (req, res) => {
  const p = await find(Payment, req.params.id);
  try {
    if (p) await L.sync(p);
    go(res, '/admin', 'Hali imekaguliwa');
  } catch (e) {
    go(res, '/admin', e.message);
  }
});

app.post('/admin/payments/:id/approve', boss, async (req, res) => {
  const p = await find(Payment, req.params.id);
  if (p) {
    p.status = 'paid';
    p.note = 'Imeidhinishwa na ' + req.user.email;
    await p.save();
  }
  go(res, '/admin', 'Imeidhinishwa');
});

app.post('/admin/notify', async (req, res) => {
  const { title, body } = req.body;
  if (title) await Note.create({ title, body });
  go(res, '/admin', 'Notification imetumwa');
});

app.post('/admin/admins', boss, async (req, res) => {
  const email = String(req.body.email).toLowerCase().trim();
  const pw = String(req.body.password || '');
  let u = await User.findOne({ email });
  if (!u) {
    if (pw.length < 8) return go(res, '/admin', 'Nywila ya admin mpya: herufi 8+');
    u = new User({ name: email.split('@')[0], email, password: await bcrypt.hash(pw, 10) });
  }
  if (u.role !== 'super') u.role = 'admin';
  await u.save();
  go(res, '/admin', 'Admin ameongezwa');
});

app.post('/admin/admins/:id/remove', boss, async (req, res) => {
  const u = await find(User, req.params.id);
  if (u?.role === 'admin') {
    u.role = 'user';
    await u.save();
  }
  go(res, '/admin', 'Ameondolewa');
});

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).send('Hitilafu imetokea, jaribu tena');
});

fs.mkdirSync(L.file('tmp'), { recursive: true });

(async () => {
  await m.connect(MONGO_URI);
  if (E.ADMIN_EMAIL && E.ADMIN_PASSWORD) {
    const email = E.ADMIN_EMAIL.toLowerCase().trim();
    if (!(await User.exists({ email }))) {
      await User.create({
        name: 'Admin Mkuu',
        email,
        password: await bcrypt.hash(E.ADMIN_PASSWORD, 10),
        role: 'super'
      });
    }
  }
  const server = app.listen(E.PORT || 3000, () => console.log('Server iko tayari'));
  server.requestTimeout = 36e5;
})();
