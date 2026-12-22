module room {
  // Two replicas can independently produce one distinct operation each.
  var owner: Set[int]
  var guest: Set[int]
  var stored: Set[int]
  var allowed: bool
  var online: bool
  var frozen: Set[int]

  action init = all {
    owner' = Set(), guest' = Set(), stored' = Set(),
    online' = true, allowed' = true, frozen' = Set()
  }
  action step = {
    nondet op = Set(0, 1, 2, 3, 4, 5).oneOf()
    val send = online and allowed and op == 3
    val save = online and op == 2
    all {
      owner' = if (save) owner.union(stored) else if (op == 0) owner.union(Set(0)) else owner,
      guest' = if (send) guest.union(stored) else if (op == 1) guest.union(Set(1)) else guest,
      stored' = if (save) stored.union(owner) else if (send) stored.union(guest) else stored,
      online' = if (op == 4) not(online) else online,
      allowed' = (allowed and op != 5),
      frozen' = if (op == 5 and allowed) stored else frozen
    }
  }
  val safety = all {
    allowed or stored.contains(1) == frozen.contains(1),
    stored.subseteq(owner.union(guest)),
    owner.union(stored).union(guest) == guest.union(stored).union(owner)
  }
}
