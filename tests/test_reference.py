import unittest, random
from datetime import date
from reference.engine import *
U=[f"U{i}" for i in range(1,9)]
class TestAllocation(unittest.TestCase):
 def test_fee_8_units(self):
  r=manager_fee(6000,U,["U1"])
  self.assertEqual(r["U1"],0); self.assertEqual(sum(r.values()),6000)
  self.assertEqual(sorted(v for v in r.values() if v),[857]*6+[858])
 def test_rotating_remainder(self):
  self.assertNotEqual(manager_fee(6000,U,["U1"]),manager_fee(6000,U,["U1"],rotation_offset=1))
 def test_changed_manager(self):
  old=manager_fee(6000,U,["U1"]);new=manager_fee(6000,U,["U3"])
  self.assertEqual(old["U1"],0);self.assertEqual(new["U3"],0);self.assertGreater(new["U1"],0)
 def test_external_manager(self):
  self.assertEqual(set(manager_fee(6000,U,[]).values()),{750})
 def test_no_eligible(self):
  with self.assertRaises(ValueError):manager_fee(6000,U,U)
 def test_duplicate_unit(self):
  with self.assertRaises(ValueError):manager_fee(6000,["U1","U1"],[])
 def test_invalid_exclusion(self):
  with self.assertRaises(ValueError):manager_fee(6000,U,["U9"])
 def test_zero_weight(self):
  with self.assertRaises(ValueError):allocate(100,{"x":0})
 def test_invalid_float(self):
  with self.assertRaises(ValueError):allocate(1.1,{"x":1})
 def test_negative_weight(self):
  with self.assertRaises(ValueError):allocate(1,{"x":-1})
 def test_mixed(self):
  r=mixed(12345,{"equal":(50,{"A":1,"B":1}),"shares":(50,{"A":300,"B":700})})
  self.assertEqual(sum(r.values()),12345); self.assertGreater(r["B"],r["A"])
 def test_single_cent(self):
  self.assertEqual(allocate(1,{"B":1,"A":1}),{"B":0,"A":1})
 def test_random_conservation(self):
  rng=random.Random(42)
  for _ in range(1000):
   w={str(i):rng.randint(1,10000) for i in range(rng.randint(1,30))}
   a=rng.randint(0,9999999);r=allocate(a,w)
   self.assertEqual(sum(r.values()),a);self.assertTrue(all(v>=0 for v in r.values()))
class TestPayments(unittest.TestCase):
 def setUp(self):
  self.ch=[Charge("oct",date(2026,10,1),8500),Charge("nov",date(2026,11,1),9500),Charge("dec",date(2026,12,1),12000),Charge("extra",date(2026,12,2),8000)]
 def test_partial(self):
  a,c=payment_allocate(10000,self.ch)
  self.assertEqual(a["oct"],8500);self.assertEqual(a["nov"],1500);self.assertEqual(c,0)
  self.assertEqual(sum(x.remaining for x in self.ch)-sum(a.values()),28000)
 def test_targeted_payment(self):
  self.assertEqual(payment_allocate(5000,self.ch,["extra"]),({"extra":5000},0))
 def test_overpay(self):
  a,c=payment_allocate(40000,self.ch)
  self.assertEqual(sum(a.values()),38000);self.assertEqual(c,2000)
 def test_unknown_charge(self):
  with self.assertRaises(ValueError):payment_allocate(100,self.ch,["no"])
 def test_duplicate_charge(self):
  with self.assertRaises(ValueError):payment_allocate(100,self.ch+[self.ch[0]])
class TestGovernanceFunds(unittest.TestCase):
 def test_skip(self):self.assertEqual(next_candidate(U,"U1",["U2"]),"U3")
 def test_wrap(self):self.assertEqual(next_candidate(U,"U8",[]),"U1")
 def test_all_skipped(self):self.assertIsNone(next_candidate(U,"U1",U[1:]))
 def test_nonapproved_skip_is_not_passed(self):self.assertEqual(next_candidate(U,"U1",[]),"U2")
 def test_fund(self):
  s=funding_schedule(1650000,300000,24)
  self.assertEqual(sum(s),1350000);self.assertEqual(s,[56250]*24)
 def test_goal_reached(self):self.assertEqual(funding_schedule(100,110,3),[0,0,0])
 def test_rounding_fund(self):self.assertEqual(funding_schedule(100,0,3),[33,33,34])
 def test_fund_true_up_is_last(self):
  s=funding_schedule(1350001,0,24);self.assertEqual(sum(s),1350001);self.assertEqual(s[:-1],[56250]*23);self.assertEqual(s[-1],56251)
 def test_journal(self):
  self.assertTrue(journal_balanced([("bank",100,0),("AR",0,100)]))
  self.assertFalse(journal_balanced([("bank",100,0),("AR",0,99)]))
  self.assertFalse(journal_balanced([("bank",100,100),("AR",0,0)]))
if __name__=="__main__":unittest.main()
