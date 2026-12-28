import json, sys, numpy as np
d = json.load(open(sys.argv[1])); m = d['model']
def rpy(r, p, y):
    c, s = np.cos, np.sin
    return np.array([[c(y),-s(y),0],[s(y),c(y),0],[0,0,1]]) @ np.array([[c(p),0,s(p)],[0,1,0],[-s(p),0,c(p)]]) @ np.array([[1,0,0],[0,c(r),-s(r)],[0,s(r),c(r)]])
def T(R, p): M = np.eye(4); M[:3,:3] = R; M[:3,3] = p; return M
def aa(a, t): a = np.array(a); K = np.array([[0,-a[2],a[1]],[a[2],0,-a[0]],[-a[1],a[0],0]]); return np.eye(3) + np.sin(t)*K + (1-np.cos(t))*K@K
def quat(q): x,y,z,w = q; return np.array([[1-2*(y*y+z*z),2*(x*y-z*w),2*(x*z+y*w)],[2*(x*y+z*w),1-2*(x*x+z*z),2*(y*z-x*w)],[2*(x*z-y*w),2*(y*z+x*w),1-2*(x*x+y*y)]])
W = {m['root']: np.eye(4)}; todo = list(m['joints'])
while todo:
    j = next(j for j in todo if j['parent'] in W); todo.remove(j)
    q = d['q'].get(j['name'], 0); M = T(aa(j['axis'], q), [0]*3) if j['type'] in ('revolute','continuous') else T(np.eye(3), np.array(j['axis'])*q) if j['type']=='prismatic' else np.eye(4)
    W[j['child']] = W[j['parent']] @ T(rpy(*j['origin']['rpy']), j['origin']['xyz']) @ M
e = max(np.abs(W[n] - T(quat(p[3:]), p[:3])).max() for n, p in d['poses'].items())
L = {l['name']: l for l in m['links']}; I = [(W[n] @ [*l['inertial']['origin']['xyz'], 1], l['inertial']['mass']) for n, l in L.items() if l.get('inertial')]
M = sum(x for _, x in I); com = sum(p[:3]*x for p, x in I)/M
eb = 0
for n, s, q in d['boxes']:   # inertia of the drawn box must equal the URDF inertia
    i = L[n]['inertial']; x, y, z = s; k = i['mass']/12; R = quat(q); A = R @ np.diag([k*(y*y+z*z), k*(x*x+z*z), k*(x*x+y*y)]) @ R.T
    v = i['I']; B = np.array([[v['ixx'],v['ixy'],v['ixz']],[v['ixy'],v['iyy'],v['iyz']],[v['ixz'],v['iyz'],v['izz']]]); eb = max(eb, np.abs(A-B).max()/np.abs(B).max())
print(f"{m['name']}: pose error {e:.1e}, mass error {abs(M-d['totals']['mass']):.1e}, COM error {np.abs(com-d['totals']['com']).max():.1e}, inertia box rel. error {eb:.1e}")
assert e < 1e-5 and abs(M-d['totals']['mass']) < 1e-9 and np.abs(com-d['totals']['com']).max() < 1e-6 and eb < 0.03
