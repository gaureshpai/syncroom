module migration {
  var legacy: Set[int]
  var hosted: Set[int]
  var approved: bool
  var live: bool
  action init = all {
    legacy' = Set(1,2), hosted' = Set(), approved' = false, live' = false
  }
  action step = {
    nondet op = Set("approve","dry","copy","cutover","rollback").oneOf()
    all {
      approved' = (approved or op == "approve"),
      hosted' = if (approved and op == "copy") legacy else hosted,
      live' = if (op == "rollback") false
        else if (op == "cutover" and hosted.size() > 0) true else live,
      legacy' = legacy
    }
  }
  val safety = all {
    hosted.size() > 0 implies (approved and hosted == legacy),
    live implies (approved and hosted == legacy),
    legacy == Set(1,2)
  }
}
