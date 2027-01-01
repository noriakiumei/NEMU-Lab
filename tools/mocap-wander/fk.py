import os, json, numpy as np
from scipy.spatial.transform import Rotation as R
SK=json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'nemu-skeleton.json'))); SK={k:np.array(v) for k,v in SK.items()}
PAR={'spine':'hips','chest':'spine','upperChest':'chest','neck':'upperChest','head':'neck'}
for s in ('left','right'):
    PAR.update({f'{s}Shoulder':'upperChest',f'{s}UpperArm':f'{s}Shoulder',f'{s}LowerArm':f'{s}UpperArm',f'{s}Hand':f'{s}LowerArm',
                f'{s}UpperLeg':'hips',f'{s}LowerLeg':f'{s}UpperLeg',f'{s}Foot':f'{s}LowerLeg',f'{s}Toes':f'{s}Foot'})
ORDER=['hips']+[k for k in ['spine','chest','upperChest','neck','head','leftShoulder','leftUpperArm','leftLowerArm','leftHand','rightShoulder','rightUpperArm','rightLowerArm','rightHand','leftUpperLeg','leftLowerLeg','leftFoot','leftToes','rightUpperLeg','rightLowerLeg','rightFoot','rightToes']]
def fk(L, hipsPos):
    """L: dict bone->Rotation (n frames) local; hipsPos (n,3) world. returns world rot & pos dicts"""
    n=len(hipsPos); W={}; P={}
    ident=R.from_quat(np.tile([0,0,0,1.],(n,1)))
    for b in ORDER:
        loc=L.get(b, ident)
        if b=='hips': W[b]=loc; P[b]=np.array(hipsPos); continue
        p=PAR[b]; W[b]=W[p]*loc; P[b]=P[p]+W[p].apply(SK[b]-SK[p])
    return W,P
