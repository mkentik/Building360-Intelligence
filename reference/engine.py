"""Small executable specification. Not production accounting or authorization."""
from dataclasses import dataclass
from datetime import date
from typing import Mapping, Sequence

def allocate(cents: int, weights: Mapping[str,int], *, tie_order: Sequence[str]|None=None) -> dict[str,int]:
    if type(cents) is not int or cents < 0:
        raise ValueError("nonnegative integer cents")
    if not weights or any(type(v) is not int or v<0 for v in weights.values()):
        raise ValueError("invalid weights")
    denominator=sum(weights.values())
    if denominator<=0:
        raise ValueError("no participating weight")
    order=list(tie_order) if tie_order is not None else sorted(weights)
    if len(order)!=len(weights) or set(order)!=set(weights):
        raise ValueError("invalid tie order")
    rank={k:i for i,k in enumerate(order)}
    raw={k:divmod(cents*w,denominator) for k,w in weights.items()}
    result={k:q for k,(q,r) in raw.items()}
    left=cents-sum(result.values())
    for k in sorted(weights,key=lambda k:(-raw[k][1],rank[k]))[:left]:
        result[k]+=1
    assert sum(result.values())==cents
    return result

def manager_fee(cents:int, units:Sequence[str], excluded:Sequence[str], *, rotation_offset:int=0):
    if len(set(units)) != len(units) or not set(excluded)<=set(units):
        raise ValueError("invalid unit set")
    active=sorted(set(units)-set(excluded))
    if not active: raise ValueError("no fee participants")
    o=rotation_offset % len(active)
    split=allocate(cents,{k:1 for k in active},tie_order=active[o:]+active[:o])
    return {k:split.get(k,0) for k in units}

def mixed(cents:int, components:Mapping[str,tuple[int,Mapping[str,int]]]):
    if not components: raise ValueError("no components")
    amounts=allocate(cents,{k:share for k,(share,_) in components.items()})
    out={}
    for k,(_,weights) in components.items():
        for unit,value in allocate(amounts[k],weights).items():
            out[unit]=out.get(unit,0)+value
    assert sum(out.values())==cents
    return out

@dataclass(frozen=True)
class Charge:
    id:str
    due:date
    remaining:int
def payment_allocate(cents:int, charges:Sequence[Charge], explicit:Sequence[str]|None=None):
    if type(cents) is not int or cents<0 or any(type(c.remaining) is not int or c.remaining<0 for c in charges):
        raise ValueError("invalid amounts")
    index={c.id:c for c in charges}
    if len(index)!=len(charges): raise ValueError("duplicate charge id")
    if explicit is None:
        order=sorted(charges,key=lambda c:(c.due,c.id))
    else:
        if len(set(explicit))!=len(explicit) or not set(explicit)<=set(index):
            raise ValueError("invalid selected charges")
        order=[index[i] for i in explicit]
    applied={}
    unapplied=cents
    for ch in order:
        pay=min(unapplied,ch.remaining)
        applied[ch.id]=pay
        unapplied-=pay
    return applied,unapplied

def next_candidate(sequence:Sequence[str],current:str,approved_skips:Sequence[str]):
    if len(set(sequence))!=len(sequence) or current not in sequence or not set(approved_skips)<=set(sequence):
        raise ValueError("invalid sequence")
    i=sequence.index(current)
    for k in list(sequence[i+1:])+list(sequence[:i]):
        if k not in approved_skips:return k
    return None

def funding_schedule(goal:int,saved:int,months:int):
    """Equal installments; the FINAL installment carries the remainder (true-up).
    Owner decision 2026-12-20: 100 cents over 3 months -> [33, 33, 34]."""
    if any(type(x) is not int for x in (goal,saved,months)) or goal<0 or saved<0 or months<=0:
        raise ValueError("invalid funding inputs")
    remaining=max(0,goal-saved)
    base,extra=divmod(remaining,months)
    schedule=[base]*months
    schedule[-1]+=extra
    return schedule

def journal_balanced(lines:Sequence[tuple[str,int,int]]) -> bool:
    """(account, debit cents, credit cents) single currency; validate account scope elsewhere."""
    return len(lines)>=2 and all(a and type(d) is int and type(c) is int and ((d>0 and c==0) or (c>0 and d==0)) for a,d,c in lines) and sum(d for a,d,c in lines)==sum(c for a,d,c in lines)
