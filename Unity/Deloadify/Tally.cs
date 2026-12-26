namespace Deloadify
{
    class Tally
    {
        float first;
        float last = float.MinValue;
        int hits;

        public bool Hit(float now, int needed, float seconds, float gap)
        {
            if (now - last < gap) return false;
            if (hits == 0 || now - first > seconds)
            {
                first = now;
                hits = 0;
            }
            last = now;
            hits++;
            if (hits < needed) return false;
            hits = 0;
            return true;
        }
    }
}
